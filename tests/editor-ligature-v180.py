"""A real subset with ff but no standalone f: native and browser export."""
import sys,io,json,subprocess,base64,copy
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1];sys.path[:0]=[str(ROOT/'tests'),str(ROOT/'native')]
from p8_helpers import models,save,OUT
from font_match import load_font
from fast_layout import font_data
from story import layout
from fontTools.ttLib import TTFont
from fontTools import subset
import fitz
from unittest.mock import patch
from type1_restore import restore_type1,suggest_delimiter
class Glyph:
 width=600
 def draw(self,pen):
  pen.moveTo((20,0));pen.lineTo((20,700));pen.lineTo((500,700));pen.lineTo((500,0));pen.closePath()
class Type1Fixture:
 def __init__(self,*args):self.font={'FontMatrix':[.001,0,0,.001,0,0],'Encoding':['.notdef']*256,'FontInfo':{}}
 def parse(self):pass
 def __getitem__(self,key):return self.font[key]
 def getGlyphSet(self):return {n:Glyph() for n in ['.notdef','ff','f']}
with patch('fontTools.t1Lib.T1Font',Type1Fixture):
 restored,coverage=restore_type1(b'fixture',{'\x0b':'ff','f':'f'},'Synthetic',pdf_encoding={'/Differences':[11,'/ff',102,'/f']})
 assert {102,0xfb00}<=coverage
 coverage.clear()
 again,cached=restore_type1(b'fixture',{'\x0b':'ff','f':'f'},'Synthetic',pdf_encoding={'/Differences':[11,'/ff',102,'/f']})
 assert again==restored and {102,0xfb00}<=cached
 different,_=restore_type1(b'fixture',{'\x0b':'ff','f':'f'},'Synthetic',pdf_encoding={'/Differences':[11,'/f',102,'/f']})
 assert different!=restored
 assert TTFont(io.BytesIO(restored)).getBestCmap()[0xfb00]=='ff'
 variants={};alias={'/Differences':[11,'/ff',102,'/f']}
 for _ in range(2):
  variant,available=restore_type1(b'fixture',{'\x0b':'f\ufe01','f':'f'},'Variant',
                                  pdf_encoding=alias,code_gids=variants)
  assert available=={ord('f')} and variants[11]!=variants[102]
  variants.clear()

class ExtensionFixture(Type1Fixture):
 def __init__(self,*args):
  super().__init__(*args)
  self.font['Encoding'][16:21]=['parenleftBig','parenleftbigg','parenrightbigg','parenrighttpA','braceleftbig']
 def getGlyphSet(self):
  return {n:Glyph() for n in ['.notdef','parenleftBig','parenleftbigg','parenrightbigg','parenrighttpA']}
with patch('fontTools.t1Lib.T1Font',ExtensionFixture):
 explicit={'\x12':'X'}
 for _ in range(2):
  hints={};gids={}
  program,chars=restore_type1(b'ext',explicit,'Extension',code_hints=hints,code_gids=gids)
  assert chars=={ord('('),ord('X')} and hints=={16:'(',17:'('}
  assert gids[16]!=gids[17] and set(gids)=={16,17,18}
  hints.clear()
 assert explicit=={'\x12':'X'}
 assert restore_type1(b'ext',explicit,'Extension')[1]=={ord('X')}
 original=dict(flowEditable=True,fontKey='face',renderMode=0,text='\x10',
               glyphs=[dict(text='\x10',w=4,h=22)],signature='stable')
 show=([[b'\x10',-1]],b'TJ')
 for entry in ({'flowGroup':0},{'structureScopes':[{}]},{'semanticScopes':[{}]}):
  obj=copy.deepcopy(original);suggest_delimiter(obj,entry,show,{16:'('});assert obj==original
 for op in [([b'\x11'],b'Tj'),([b'\x10\x11'],b'Tj')]:
  obj=copy.deepcopy(original);suggest_delimiter(obj,{},op,{16:'(',17:'('});assert obj==original
 obj=copy.deepcopy(original);suggest_delimiter(obj,{},show,{16:'('})
 assert obj['outlineInferred'] and obj['text']==obj['glyphs'][0]['text']=='('
 assert obj['signature']=='stable' and obj['fontKey']=='face'
 group=copy.deepcopy(original)
 group.update(text='\x10\x11 ',glyphs=[dict(text=c,w=4,h=21) for c in '\x10\x11'])
 pair=([[b'\x10',-5,b'\x11']],b'TJ')
 broken=copy.deepcopy(group)
 broken['glyphs'][1]['text']='x'
 suggest_delimiter(broken,{},pair,{16:'(',17:')'})
 assert broken['text']=='\x10\x11 ' and broken['glyphs'][0]['text']=='\x10'
 suggest_delimiter(group,{},pair,{16:'(',17:')'})
 assert group['text']=='() ' and group['outlineInferred']
 assert ''.join(g['text'] for g in group['glyphs'])=='()'
 gap=copy.deepcopy(original)
 gap.update(text='\x10 \x11',glyphs=[dict(text=c,w=0 if c==' ' else 4,h=0 if c==' ' else 21) for c in '\x10 \x11'])
 ambiguous=copy.deepcopy(gap);ambiguous['glyphs'][1]['w']=1
 suggest_delimiter(ambiguous,{},pair,{16:'(',17:')'})
 assert ambiguous['text']=='\x10 \x11'
 suggest_delimiter(gap,{},pair,{16:'(',17:')'})
 assert gap['text']=='( )'
class MathFixture(Type1Fixture):
 def __init__(self,*args):
  super().__init__(*args)
  self.font['Encoding'][4:6]=['squaresolid','squaresmallsolid']
  self.font['Encoding'][65]='A'
 def getGlyphSet(self):
  return {n:Glyph() for n in ['.notdef','squaresolid','squaresmallsolid','A']}
with patch('fontTools.t1Lib.T1Font',MathFixture):
 for _ in range(2):
  hints={};resolved={}
  _,chars=restore_type1(b'math',None,'ABCDEF+MSAM10',code_hints=hints,code_map=resolved)
  assert chars==set(map(ord,'A■⋅')) and hints=={4:'■',5:'⋅'}
  assert resolved=={'A':'A','\x04':'■','\x05':'⋅'}
  hints.clear();resolved.clear()
 hints={};_,chars=restore_type1(b'math',{'\x05':'X'},'MSAM10',code_hints=hints)
 assert chars==set(map(ord,'X■')) and hints=={4:'■'}
 hints={};_,chars=restore_type1(b'math',None,'Other',code_hints=hints)
 assert chars=={ord('A')} and not hints
from ligatures import cluster
gs=[dict(text=c,originX=10,baseline=40,start=i,end=i+1) for i,c in enumerate('fi\x8d')]
assert cluster(gs,0,{0xfb01})==('ﬁ','fi\x8d',3)
assert cluster([*gs[:2],dict(gs[2],originX=11)],0,{0xfb01})==('ﬁ','fi',2)
font=TTFont(ROOT/'native/fonts/DejaVuSans.ttf');sub=subset.Subsetter();sub.populate(text='\ufb00xz');sub.subset(font)
buf=io.BytesIO();font.save(buf);d=fitz.open();p=d.new_page();p.insert_font(fontname='Subset',fontbuffer=buf.getvalue());p.insert_text((50,80),'\ufb00x',fontname='Subset',fontsize=20);raw=d.tobytes()
_,ms=models(raw);m=ms[0];assert m['text']=='ffx';face=load_font(m['fontKey']);assert 102 not in face['coverage'] and 0xfb00 in face['coverage']
m['text']='ffz'
for fast in [False,True]:
 model=copy.deepcopy(m)
 if fast:
  data=font_data(m['fontKey'])
  code="""import {fastLayout} from './src/fast-layout.mjs';let s='';for await(const c of process.stdin)s+=c;const {model,data}=JSON.parse(s);const result=fastLayout(model,(ch,style)=>({width:(data.advances[ch.codePointAt(0)]||0)*style.size,fontKey:data.key,fallback:!data.coverage.includes(ch.codePointAt(0))}));console.log(JSON.stringify(result));"""
  model['fastLayout']=json.loads(subprocess.check_output(['node','--input-type=module','-e',code],input=json.dumps({'model':model,'data':data}).encode(),cwd=ROOT))
 result=layout(model);assert result['mappingComplete'] and not result['overflow']
 changed=save(raw,model,result=result)
 with fitz.open(stream=changed,filetype='pdf') as output:assert ''.join(output[0].get_text().split())=='ffz'
 _,again=models(changed);assert again[0]['text']=='ffz'
print('PASS: Type1 PDF encoding overrides and subset-only ff ligature survive native/browser editing, PDF save and reopen')

# The first line has Tm, Tf, TJ in a shared BT. Its discretionary hyphen
# must remain searchable and the next line must not move ahead of the edit.
with fitz.open() as doc:
    page=doc.new_page()
    page.insert_font(fontname='Body',fontfile=str(ROOT/'native/fonts/DejaVuSans.ttf'))
    page.insert_text((40,75),'inter\xad\nnational text',fontname='Body',fontsize=12)
    raw=doc.tobytes()
    below=doc[0].get_pixmap(clip=fitz.Rect(0,80,280,130)).samples
_, paragraphs=models(raw)
first=next(m for m in paragraphs if m['text']=='inter\xad')
first['text']='Inter\xad'
changed=save(raw,first)
assert any(m['text']==first['text'] for m in models(changed)[1])
with fitz.open(stream=changed,filetype='pdf') as output:
    assert output[0].get_text().splitlines()==['Inter\xad','national text']
    assert output[0].get_pixmap(clip=fitz.Rect(0,80,280,130)).samples==below
print('PASS: soft hyphen, shared text order and following line pixels')
