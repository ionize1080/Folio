"""Publish content-addressed fonts without exposing partial files to workers."""
import hashlib
import errno
import json
import os
import re
import tempfile
import time
from pathlib import Path


if os.name == 'nt':
    import ctypes
    from ctypes import wintypes
    import msvcrt

    _kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    _open_shared = _kernel.CreateFileW
    _open_shared.restype = wintypes.HANDLE
    _open_shared.argtypes = (wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD,
                            wintypes.LPVOID, wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE)
    _kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
    _rename = _kernel.SetFileInformationByHandle
    _rename.argtypes = (wintypes.HANDLE, ctypes.c_int, wintypes.LPVOID, wintypes.DWORD)
    _rename.restype = wintypes.BOOL

    class _RenameInfo(ctypes.Structure):
        _fields_ = [('flags', wintypes.DWORD), ('root', wintypes.HANDLE),
                    ('length', wintypes.DWORD), ('name', wintypes.WCHAR * 1)]


def _replace_shared_metadata(temporary, path):
    """NTFS can keep an old metadata snapshot alive until its last read."""
    if os.name != 'nt' or path.suffix != '.json':
        return False
    handle = _open_shared(temporary, 0x10000, 1 | 2 | 4, None, 3, 0, None)  # DELETE
    if handle == wintypes.HANDLE(-1).value:
        return False
    try:
        name = os.path.abspath(path).encode('utf-16-le')
        buffer = ctypes.create_string_buffer(ctypes.sizeof(_RenameInfo) + len(name))
        request = _RenameInfo.from_buffer(buffer)
        request.flags = 1 | 2  # REPLACE_IF_EXISTS | POSIX_SEMANTICS
        request.length = len(name)
        ctypes.memmove(ctypes.addressof(buffer) + _RenameInfo.name.offset, name, len(name))
        # FileRenameInfoEx. Older filesystems retain the bounded retry path.
        return bool(_rename(handle, 22, buffer, len(buffer)))
    finally:
        _kernel.CloseHandle(handle)


def read_cache_bytes(path):
    """Readers keep a snapshot but allow another worker to publish the next one."""
    if os.name != 'nt':
        return path.read_bytes()
    # Python's default Windows open denies FILE_SHARE_DELETE, so a stream
    # of simultaneous readers can starve os.replace even with backoff.
    handle = _open_shared(os.fspath(path), 0x80000000, 1 | 2 | 4, None, 3, 0, None)
    if handle == wintypes.HANDLE(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        fd = msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
    except BaseException:
        _kernel.CloseHandle(handle)
        raise
    with os.fdopen(fd, 'rb') as source:
        return source.read()


def sharing_violation(error):
    # pathlib's Windows read-open failures can have errno=EACCES without a
    # winerror, whereas replace reports Win32 sharing/access-denied codes.
    return os.name == 'nt' and (
        getattr(error, 'winerror', None) in (5, 32, 33)
        or isinstance(error, PermissionError) and error.errno == errno.EACCES)


def _matches(path, data):
    try:
        return path.stat().st_size == len(data) and read_cache_bytes(path) == data
    except OSError:
        return False


def _publish(path, data):
    if _matches(path, data):
        return
    fd, temporary = tempfile.mkstemp(dir=path.parent, suffix='.font.tmp')
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write(data)
        # A concurrent worker may already have published the identical file.
        # Avoid replacing a live font program on Windows in that case.
        for attempt in range(7):
            if _matches(path, data):
                break
            try:
                os.replace(temporary, path)
                break
            except OSError as error:
                if _matches(path, data):
                    break
                if sharing_violation(error) and _replace_shared_metadata(temporary, path):
                    break
                # Windows readers may briefly deny delete/replace sharing.
                # Keep the complete temporary file and bound that wait to
                # 126 ms; permission and I/O failures still surface otherwise.
                if not sharing_violation(error) or attempt == 6:
                    raise
                time.sleep(.002 * 2**attempt)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def _valid_metadata(info):
    return (isinstance(info, dict) and isinstance(info.get('name'), str)
            and isinstance(info.get('coverage'), list)
            and all(type(cp) is int and 0 <= cp <= 0x10ffff for cp in info['coverage']))


def publish_font(cache, key, blob, info):
    """Repair interrupted old entries; publish the complete program before JSON.

    Readers use JSON as the availability marker. Identical entries retain their
    timestamps, so repeated selections do not invalidate loaded coverage caches.
    """
    if not isinstance(key, str) or not re.fullmatch('[0-9a-f]{32}', key):
        raise ValueError('Invalid font cache key')
    if hashlib.sha256(blob).hexdigest()[:32] != key:
        raise ValueError('Font cache content does not match its key')
    if not _valid_metadata(info):
        raise ValueError('Invalid font cache metadata')
    cache = Path(cache)
    cache.mkdir(parents=True, exist_ok=True)
    _publish(cache/(key+'.ttf'), blob)
    path = cache/(key+'.json')
    # Existing writers used different JSON whitespace/order. Semantic equality
    # keeps their valid entries stable too; malformed JSON is atomically repaired.
    try:
        previous = json.loads(read_cache_bytes(path))
        if _valid_metadata(previous):
            # Names can be aliases of the same content and codepoint order is
            # irrelevant. Retain those valid entries, including their timestamp.
            if (previous.get('coverageVersion') == info.get('coverageVersion')
                    and (not info.get('browserReadyVersion') or
                         previous.get('browserReadyVersion')==info['browserReadyVersion'] or
                         (previous.get('browserReadyVersion') in (2,3,4) and
                          info['browserReadyVersion'] in (1,2,3) and
                          previous['browserReadyVersion']>info['browserReadyVersion']))
                    and set(previous['coverage']) == set(info['coverage'])):
                return
            # Old writers may still be running when the rebuilt worker opens
            # a draft. Never broaden verified subset coverage on downgrade.
            if (previous.get('coverageVersion') in (2,3) and
                    (info.get('coverageVersion') not in (2,3) or
                     info['coverageVersion']<previous['coverageVersion'])):
                return
    except (OSError, ValueError):
        pass
    _publish(path, json.dumps(info, ensure_ascii=True, sort_keys=True).encode('utf-8'))
