import {PDFHexString,PDFString} from "./vendor/pdf-lib.js";

// ISO 32000-2 7.3.4.2–3. Normalize line endings before interpreting
// escapes and ignore PDF whitespace between hexadecimal digits.
function normalized(value) {
  const raw=value.asString();
  if(value instanceof PDFHexString){
    const hex=raw.replace(/[\0\t\n\f\r ]/g,"");
    return hex===raw?value:PDFHexString.of(hex);
  }
  return raw.includes("\r")?PDFString.of(raw.replace(/\r\n?/g,"\n")):value;
}
export const pdfStringBytes=value=>normalized(value).asBytes();

// ISO 32000-2 7.9.2.2. A PDF text string may start with a UTF-8 BOM
// (PDF 2.0). Byte strings such as name-tree keys are still compared by
// their original bytes, even if two labels display the same text.
const utf8=new TextDecoder("utf-8");
const utf16=new TextDecoder("utf-16be");
export function decodePdfText(value,bytes=pdfStringBytes(value),display=true) {
  const text=bytes[0]===0xef && bytes[1]===0xbb && bytes[2]===0xbf
    ? utf8.decode(bytes)
    : bytes[0]===0xfe && bytes[1]===0xff ? utf16.decode(bytes) : null;
  if(text===null)return normalized(value).decodeText();
  return display ? text.replace(/\x1b[a-zA-Z]{2}(?:[a-zA-Z]{2})?\x1b/g,"") : text;
}
