import {test} from "node:test";
import assert from "node:assert/strict";
import {makeNode,depths,portableBookmarks,withExchangeLinks} from "../src/model.mjs";
import {bookmarkHTML} from "../src/bookmark-html.mjs";
import {readBookmarkXML,resolveXMLNames,writeBookmarkXML} from "../src/bookmark-xml.mjs";

function plain(nodes){
  const levels=depths(nodes);
  return nodes.map(({id,parent,sourceRef,...n})=>[levels.get(id),n]);
}

test("XML round-trips every local page view with exact zero and null operands",()=>{
  const cases={XYZ:[0,null,1.25],Fit:[],FitH:[null],FitV:[-1.2],FitR:[-45,0,360.1,700],FitB:[],FitBH:[0],FitBV:[17]};
  const nodes=[];
  for(const [mode,args]of Object.entries(cases)){
    const n=makeNode("“测” &</Title> <"+mode+">",nodes.length+1,nodes.at(-1)?.id??null);
    Object.assign(n.target,{mode,args});
    n.bold=!!(nodes.length&1);n.italic=!!(nodes.length&2);n.open=!!(nodes.length&4);
    n.color="#028dff";
    nodes.push(n);
  }
  nodes.push(makeNode("Root",2));
  const text=writeBookmarkXML(nodes);
  assert.match(text,/Page="1 XYZ 0 null 1.25"/);
  assert.match(text,/&amp;&lt;\/Title&gt;/);
  const data=readBookmarkXML(text);
  assert.equal(data.skipped,0);
  assert.deepEqual(plain(data.nodes),plain(nodes));
});

test("preserve PDF strings through XML 1.0 and iText whitespace normalization without overwriting renames",()=>{
  const a=makeNode("  A\t \r\nB\x02🌈\n"),b=makeNode("注\ud802\0释",3,a.id);
  const xml=writeBookmarkXML([a,b]);
  assert.doesNotMatch(xml,/[\x00-\x08]|\ud802/u);
  assert.deepEqual(plain(readBookmarkXML(xml).nodes),plain([a,b]));
  const normalized=xml.replace(/>  A.*?<Title/s,">A B\n    <Title");
  assert.equal(readBookmarkXML(normalized).nodes[0].title,a.title);
  assert.equal(readBookmarkXML(normalized.replace(">A B",">Changed")).nodes[0].title,"Changed");
  // Optional extension attributes may only supply whitespace or nonportable characters.
  const forged=normalized.replace(/FolioLayout="(\w+)\.[^"]+"/,'FolioLayout="$1.0:0073"');
  assert.equal(readBookmarkXML(forged).nodes[0].title,"A B");
});

test("read the published flat ITEM hierarchy without guessing numeric action codes",()=>{
  const data=readBookmarkXML('<BOOKMARKS><SOURCEDOCUMENT><PATH>C:/test.pdf</PATH></SOURCEDOCUMENT>'+
    '<ITEM><NAME>A &amp; B</NAME><FLAGS>3</FLAGS><INDENT>0</INDENT><VALID>TRUE</VALID>'+
    '<COLOR><COLORSPACE>1</COLORSPACE><COMPONENT0>16384</COMPONENT0><COMPONENT1>0</COMPONENT1>'+
    '<COMPONENT2>65536</COMPONENT2></COLOR><ACTION>2</ACTION><PAGE>3</PAGE></ITEM>'+
    '<ITEM><NAME><![CDATA[<child>]]></NAME><INDENT>1</INDENT><ACTION>GoTo</ACTION><PAGE>4 /Fit</PAGE></ITEM>'+
    '<ITEM><NAME>Next</NAME><ACTION>GoTo</ACTION><PAGE>7</PAGE><VALID>FALSE</VALID></ITEM></BOOKMARKS>');
  const [root,child,last]=data.nodes;
  assert.equal(root.title,"A & B");assert.equal(root.color,"#4000ff");assert.ok(root.bold&&root.italic);
  assert.equal(child.parent,root.id);assert.equal(child.title,"<child>");
  assert.deepEqual(child.target,{kind:"dest",page:4,mode:"Fit",args:[]});
  assert.equal(last.parent,null);
  assert.deepEqual(data.skippedAt,[0,2]);
});

test("bind name-only bookmarks against unambiguous local destinations",()=>{
  const data=readBookmarkXML(String.raw`<Bookmark>
    <Title Action="GoTo" Named="Part\040I">One</Title>
    <Title Action="GoTo" Named="Repeat">Two</Title>
    <Title Action="GoTo" Named="Unknown">Three</Title>
  </Bookmark>`);
  assert.deepEqual(data.skippedAt,[0,1,2]);
  const base=makeNode("a",4).target;
  resolveXMLNames(data,[{...base,name:"Part I"},{...base,named:"Part I"},
    {...base,name:"Repeat"},{...base,page:5,name:"Repeat"}]);
  assert.deepEqual(data.nodes[0].target,{...base,named:"Part I"});
  assert.deepEqual(data.skippedAt,[1,2]);
  assert.equal(data.skipped,2);
});

test("malformed or unsupported actions remain editable headings",()=>{
  const attrs=['Action="JavaScript" Code="ignore"','Action="Launch" File="app.exe"',
    'Action="GoTo" Page="1 Fit" Next="action"','Action="GoTo" Page="0 Fit"',
    'Action="GoTo" Page="3 FitR 0 null 2 4"','Action="GoTo" Page="1 XYZ null null -1"',
    'Action="GoTo" Page="1 XYZ null 1e999 0"','Action="GoTo" Page="2 constructor"',
    'Action="GoTo" Page="3 Fit 1"','Action="GoTo" Page="999999999999999999 Fit"',
    'Action="GoTo" Page="3 Fit" File="another.pdf"','Action="URI" URI="javascript:bad()"'];
  const data=readBookmarkXML("<Bookmark>"+attrs.map((a,i)=>'<Title '+a+'>'+i+'</Title>').join("")+"</Bookmark>");
  assert.equal(data.skipped,attrs.length);
  assert.ok(data.nodes.every(n=>n.target.kind==="none"));
  assert.doesNotMatch(writeBookmarkXML(data.nodes),/Action=|File=|Code=|URI=/);
});

test("XML rejects entity declarations, invalid structure and unbounded input before import",()=>{
  for(const text of [
    '<!DOCTYPE Bookmark [<!ENTITY test SYSTEM "file:///missing">]><Bookmark><Title>&test;</Title></Bookmark>',
    '<?xml-stylesheet href="x"?><Bookmark/>','<Other/>','<Bookmark>extra</Bookmark>',
    '<Bookmark><Other/></Bookmark>','<Bookmark><Title>&broken;</Title></Bookmark>',
    '<Bookmark><Title Color="1 0 -1"/></Bookmark>','<Bookmark><Title Page="1" Page="2"/></Bookmark>',
    '<Bookmark><Title>'+"x".repeat(32769)+'</Title></Bookmark>',
    '<Bookmark>'+"<Title>".repeat(1025)+"</Title>".repeat(1025)+'</Bookmark>',
    '<BOOKMARKS><ITEM><NAME>N</NAME><INDENT>1</INDENT></ITEM></BOOKMARKS>',
    '<BOOKMARKS><ITEM><NAME>a</NAME><NAME>b</NAME></ITEM></BOOKMARKS>',
  ])assert.throws(()=>readBookmarkXML(text),/XML|过大/);
});
test("XML offers only web and portable PDF links, keeping remote page zero distinct from local page one",()=>{
  const data=readBookmarkXML('<Bookmark>'+
    '<Title Action="URI" URI="https://example.org/index?a=1&amp;b=2">Website</Title>'+
    '<Title Action="GoToR" File="folder/Guide #1.pdf" Page="0 /XYZ 0 null 1.25" NewWindow="false">First</Title>'+
    '<Title Action="GoToR" File="Guide.pdf" NamedN="A">Name</Title>'+
    '<Title Action="GoToR" File="Guide.pdf" Named="A\\040B">Text</Title>'+
    '<Title Action="GoToR" File="目录/图解🌍.pdf" Page="1 FitH 42">Figure</Title></Bookmark>');
  assert.equal(data.skipped,5);
  assert.ok(data.nodes.every(n=>n.target.kind==="none"));
  assert.equal(data.links.length,5);
  assert.doesNotMatch(writeBookmarkXML(data.nodes),/example\.org|GoToR/);
  const nodes=withExchangeLinks(data.nodes,data.links);
  assert.equal(nodes[0].target.uri,"https://example.org/index?a=1&b=2");
  assert.deepEqual(nodes[1].target.remote,{file:"folder/Guide #1.pdf",
    destination:{page:1,mode:"XYZ",args:[0,null,1.25]},newWindow:false});
  const xml=writeBookmarkXML(nodes);
  assert.match(xml,/Page="0 XYZ 0 null 1.25"/);
  assert.doesNotMatch(xml,/File="目录/);
  assert.match(xml,/FolioPath=/);
  assert.deepEqual(readBookmarkXML(xml).links,data.links);
  const html=bookmarkHTML(nodes,"guide.pdf");
  assert.match(html,/href="https:\/\/example.org\/index\?a=1&amp;b=2" rel="noreferrer noopener"/);
  assert.match(html,/\.\/folder\/Guide%20%231.pdf#page=1/);
  assert.match(html,/\.\/Guide.pdf#nameddest=A%20B/);
  assert.ok(html.includes(encodeURIComponent("图解🌍.pdf")+"#page=2"));
  const plain=portableBookmarks(nodes);
  assert.equal(plain.links,undefined);
  const selected=portableBookmarks(nodes,"selected",new Set([nodes[1].id,nodes[3].id]),true);
  assert.deepEqual(selected.links.map(x=>x.index),[0,1]);
  const manual=withExchangeLinks(selected.nodes,selected.links,new Map([[0,5]]));
  assert.equal(manual[0].target.kind,"none");
  assert.deepEqual(manual[1].target,nodes[3].target);
});

test("XML ignores unsupported protocols, absolute paths, traversal and chained actions even with links enabled",()=>{
  const files=["/a.pdf","C:/a.pdf","//host/a.pdf","..\\a.pdf","dir/../a.pdf","data/file.txt",
    "./%2e%2e/file.pdf","con.pdf","one//two.pdf","a\u202e.pdf"];
  const attrs=files.map(file=>'Action="GoToR" File="'+file+'" Page="1 Fit"');
  for(const uri of ["file:///a.pdf","http://name:pwd@example.org","javascript:bad()","data:text/html,hello",
    "mailto:me@example.org"])attrs.push('Action="URI" URI="'+uri+'"');
  attrs.push('Action="URI" URI="https://example.org" Next="DoMore"',
    'Action="GoToR" File="a.pdf" Page="0 Fit" Named="n"',
    'Action="GoToR" FolioPath="..%2Fa.pdf" Page="0 Fit"',
    'Action="GoToR" File="a.pdf" Page="0 Fit" FolioPath="b.pdf"',
    'Action="GoToR" File="a.pdf" Page="0 Fit" Code="doStuff()"');
  const r=readBookmarkXML("<Bookmark>"+attrs.map(a=>'<Title '+a+'>x</Title>').join("")+"</Bookmark>");
  assert.equal(r.skipped,attrs.length);
  assert.equal(r.links,undefined);
  assert.doesNotMatch(bookmarkHTML(r.nodes,"example.pdf"),/href=/);
});
