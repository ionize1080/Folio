// Match PDF.js before and after an optional page-only repair. In particular,
// never enlarge the reader's visible rectangle to expose cropped-out content.
async function samePageViews(pdf,info,numbers) {
  if(pdf.numPages!==info.pageCount)return false;
  for(const n of numbers){
    const page=await pdf.getPage(n);
    const {box,rotation,userUnit}=info.pages[n-1];
    const expected=[box.x,box.y,box.x+box.width,box.y+box.height];
    if(page.rotate!==rotation||page.userUnit!==userUnit||
       !expected.every((v,i)=>Math.abs(page.view[i]-v)<1e-5))return false;
  }
  return true;
}

async function verifiedPageCopy(original,parse) {
  const {temp,pdf,info}=original;
  const pages=info.invalidPageGeometry;
  let replacement;
  try {
    if(!await samePageViews(pdf,info,pages))return original;
    const bytes=await new Promise((resolve,reject)=>{
      temp.onmessage=e=>resolve(e.data.error?null:e.data.result);
      temp.onerror=reject;
      temp.postMessage({id:1,method:"pageBoxCopy"});
    });
    if(!(bytes instanceof Uint8Array)||bytes.byteLength>768*1024*1024)return original;
    replacement=await parse(bytes);
    if(replacement.info.invalidPageGeometry?.length||
       replacement.info.pageCount!==info.pageCount||
       replacement.info.nodes.length!==info.nodes.length||
       !await samePageViews(replacement.pdf,info,pages))return original;
    const result={...replacement,bytes,openedEncrypted:false,geometryCopy:pages};
    replacement=null;
    temp.terminate();
    await pdf.destroy().catch(()=>{});
    return result;
  }catch{
    // An unsupported index or failed check must not discard a readable file.
    return original;
  }finally{
    if(replacement){
      replacement.temp.terminate();
      await replacement.pdf.destroy().catch(()=>{});
    }
  }
}

// Keep the current document intact until BOTH parsers accept the decrypted bytes.
// The regular parser stays strict; ignoreEncryption is not a decrypt operation.
export async function preparePDFOpen(bytes, { parse, unlock, repair, checkGeometry=false }) {
  try {
    const opened={ ...(await parse(bytes)), bytes, openedEncrypted: false };
    if(checkGeometry&&opened.info.invalidPageGeometry?.length)return verifiedPageCopy(opened,parse);
    return opened;
  } catch (error) {
    if (error.code === 'PDF_INVALID_OBJECT' && repair) {
      const result = await repair(bytes);
      if (result === null) return null;
      if (!result?.repaired || !result.verified || result.encrypted || result.signed ||
          result.needsPassword || !result.bytes?.length)
        throw Error('未能验证修复结果，原文档保持不变');
      const copy = new Uint8Array(result.bytes);
      const parsed = await parse(copy);
      if (result.reviewKind && (!["objects", "content"].includes(result.reviewKind) ||
          parsed.info?.pageCount !== result.pages || parsed.pdf?.numPages !== result.pages)) {
        parsed.temp?.terminate();
        await parsed.pdf?.destroy?.();
        throw Error("修复后页面结构发生变化，已停止打开");
      }
      return { ...parsed, bytes: copy, openedEncrypted: false, repaired: true,
        ...(result.reviewKind ? { reviewKind: result.reviewKind } : {}) };
    }
    if (error.code !== 'PDF_ENCRYPTED') throw error;
  }
  const result = await unlock(bytes);
  if (result === null) return null;
  if (!result?.bytes?.length || result.needsPassword)
    throw Error('解密未完成，原文档保持不变');
  const plain = new Uint8Array(result.bytes);
  return { ...(await parse(plain)), bytes: plain, openedEncrypted: true, signed: !!result.signed };
}

export async function decryptForOpen({ bytes, name, modal, closeModal, setCleanup, setBusy }) {
  if (!window.desktop?.qpdf) throw Error('此文档已加密，请使用包含 qpdf 引擎的完整 1.1 便携版');
  setBusy(true, '正在检查文档密码…');
  // Permission-restricted PDFs with an empty user password open without a prompt.
  const first = await window.desktop.qpdf({ command: 'qpdf-decrypt', bytes, password: '' });
  if (!first.needsPassword) return first;
  return new Promise(resolve => {
    let closed = false, running = false;
    const $ = selector => document.querySelector(selector);
    const finish = result => {
      if (closed) return;
      closed = true;
      $('#open-password').value = '';
      setCleanup(null);
      closeModal();
      resolve(result);
    };
    const submit = async () => {
      if (closed || running) return;
      running = true;
      let password = $('#open-password').value;
      $('#open-password').value = '';
      $('#open-password-submit').disabled = true;
      $('#open-password-status').textContent = '正在验证密码并解密…';
      setBusy(true, '正在解密文档…');
      try {
        const result = await window.desktop.qpdf({ command: 'qpdf-decrypt', bytes, password });
        password = null;
        if (closed) return;
        if (result.needsPassword) {
          $('#open-password-status').textContent = '密码不正确，请重新输入。';
          $('#open-password').setAttribute('aria-invalid', 'true');
          $('#open-password').focus();
        } else finish(result);
      } catch (error) {
        if (!closed) $('#open-password-status').textContent = error.message;
      } finally {
        password = null;
        running = false;
        if (!closed) { $('#open-password-submit').disabled = false; setBusy(true, '等待文档密码…'); }
      }
    };
    modal('打开加密文档', `<p id="open-password-file"></p><label>文档密码<input id="open-password" type="password" autocomplete="off" maxlength="4096" aria-describedby="open-password-status"></label><p id="open-password-status" role="status">请输入打开此 PDF 所需的密码。</p><p class="hint">密码仅用于本次打开。原文件保持不变，首次保存将另存为无密码副本。</p>`, [
      { text: '取消', run: closeModal },
      { text: '打开文档', id: 'open-password-submit', primary: true, run: submit },
    ]);
    $('#open-password-file').textContent = name;
    $('#open-password').onkeydown = e => {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submit(); }
    };
    $('#open-password').oninput = () => $('#open-password').removeAttribute('aria-invalid');
    setCleanup(() => {
      if (closed) return;
      closed = true;
      $('#open-password').value = '';
      if (running) window.desktop.cancelQpdf?.();
      resolve(null);
    });
    setBusy(true, '等待文档密码…');
    $('#open-password').focus();
  });
}
