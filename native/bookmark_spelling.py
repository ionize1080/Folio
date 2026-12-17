"""Read-only local dictionaries through the Windows Spell Checking API.

The bridge deals in short word lists. No paths, document data or custom
dictionary writes are needed. HRESULT and UTF-16 conventions follow
spellcheck.h (ISpellCheckerFactory, ISpellChecker and ISpellingError).
"""
import ctypes as C
import sys
import unicodedata
from contextlib import contextmanager
from uuid import UUID

_PTR = C.c_void_p
_OUT = C.POINTER(_PTR)
_UINT = C.c_uint32
_CLSID = UUID("7AB36653-1796-484B-BDFA-E74F1DB7C1DC").bytes_le
_IID = UUID("8E018A9D-2415-4677-BF08-794EA61F94BB").bytes_le


def _checked(hr):
    if hr < 0:
        raise OSError(hr, "Windows spell checker")
    return hr


def _invoke(obj, slot, types=(), *args):
    if not obj:
        raise OSError("Windows spell checker unavailable")
    vtable = C.cast(obj, C.POINTER(C.POINTER(_PTR)))[0]
    f = C.WINFUNCTYPE(C.c_long, _PTR, *types)(vtable[slot])
    return _checked(f(obj, *args))


@contextmanager
def _reference(ptr):
    try:
        yield ptr
    finally:
        if ptr:
            _invoke(ptr, 2)  # IUnknown::Release


@contextmanager
def _factory():
    if sys.platform != "win32":
        raise OSError("Windows spell checker unavailable")
    dll = C.WinDLL("ole32")
    dll.CoInitializeEx.argtypes = [_PTR, _UINT]
    dll.CoUninitialize.restype = None
    dll.CoCreateInstance.argtypes = [_PTR, _PTR, _UINT, _PTR, _OUT]
    dll.CoTaskMemFree.argtypes = [_PTR]
    dll.CoTaskMemFree.restype = None
    hr = dll.CoInitializeEx(None, 0)
    if hr != -2147417850:  # RPC_E_CHANGED_MODE, the thread already has an STA.
        _checked(hr)
    try:
        with _reference(_PTR()) as factory:
            _checked(dll.CoCreateInstance(_CLSID, None, 1 | 4, _IID, C.byref(factory)))
            yield dll, factory
    finally:
        if hr >= 0:
            dll.CoUninitialize()


def _strings(dll, enum, limit):
    result = []
    for _ in range(limit):
        ptr, fetched = _PTR(), _UINT()
        try:
            if _invoke(enum, 3, (_UINT, _OUT, C.POINTER(_UINT)), 1,
                       C.byref(ptr), C.byref(fetched)) or not fetched.value:
                break
            if ptr:
                result.append(C.wstring_at(ptr))
        finally:
            if ptr:
                dll.CoTaskMemFree(ptr)
    return result


def _languages(dll, factory):
    with _reference(_PTR()) as enum:
        _invoke(factory, 3, (_OUT,), C.byref(enum))
        return _strings(dll, enum, 256)


def _suggest(dll, checker, word):
    with _reference(_PTR()) as enum:
        _invoke(checker, 5, (C.c_wchar_p, _OUT), word, C.byref(enum))
        return _strings(dll, enum, 8) if enum else []


def _value(obj, slot):
    n = _UINT()
    _invoke(obj, slot, (C.POINTER(_UINT),), C.byref(n))
    return n.value


def _errors(dll, checker, text):
    result = []
    with _reference(_PTR()) as enum:
        _invoke(checker, 4, (C.c_wchar_p, _OUT), text, C.byref(enum))
        for _ in range(2*len(text)+1):
            with _reference(_PTR()) as issue:
                if _invoke(enum, 3, (_OUT,), C.byref(issue)) or not issue:
                    break
                start, length, action = (_value(issue, slot) for slot in (3, 4, 5))
                replacement = None
                if action == 2:
                    ptr = _PTR()
                    try:
                        _invoke(issue, 6, (_OUT,), C.byref(ptr))
                        if ptr:
                            replacement = C.wstring_at(ptr)
                    finally:
                        if ptr:
                            dll.CoTaskMemFree(ptr)
                if length and action:
                    result.append([start, length, action, replacement])
    return result


@contextmanager
def _open(factory, tag):
    with _reference(_PTR()) as checker:
        _invoke(factory, 5, (C.c_wchar_p, _OUT), tag, C.byref(checker))
        yield checker


def _word(value):
    return (isinstance(value, str) and 1 <= len(value) <= 80 and value[0].isalpha()
            and all(c.isalpha() or c in ("'", "’") or unicodedata.category(c).startswith("M")
                    for c in value))


def _check(dll, checker, words):
    # Words are separated by newlines to prevent cross-word corrections.
    # Only accept complete tokens. COM offsets count UTF-16 code units.
    result = []
    for start in range(0, len(words), 128):
        batch = words[start:start+128]
        offsets, position = {}, 0
        for index, word in enumerate(batch):
            width = len(word.encode("utf-16-le")) // 2
            offsets[position, width] = start + index
            position += width + 1
        for at, count, action, replacement in _errors(dll, checker, "\n".join(batch)):
            if action not in (1, 2) or (at, count) not in offsets:
                continue
            result.append({"index": offsets[at, count], "replacement": replacement})
    return result


def process(args):
    op = args.get("operation")
    words = args.get("words")
    if op not in ("languages", "check", "suggest"):
        raise ValueError("拼写检查参数无效")
    if op != "languages" and (
            not isinstance(words, list) or not 1 <= len(words) <= (1 if op == "suggest" else 1024)
            or not all(_word(s) for s in words)):
        raise ValueError("拼写检查参数无效")
    try:
        with _factory() as (dll, factory):
            tags = _languages(dll, factory)
            if op == "languages":
                return {"languages": tags}
            language = args.get("language")
            if language not in tags:
                raise ValueError("所选拼写词典不可用")
            with _open(factory, language) as checker:
                if op == "suggest":
                    return {"suggestions": _suggest(dll, checker, words[0])}
                return {"issues": _check(dll, checker, words)}
    except OSError as error:
        if op == "languages":
            return {"languages": []}
        raise ValueError("所选拼写词典不可用") from error
