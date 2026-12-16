"""Direct save and frontend reject stranded pronunciation labels equally."""
from pathlib import Path
import base64, copy, json, sys, subprocess
ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'tests'), str(ROOT/'native'), str(ROOT/'native/vendor')]
from p8_helpers import models, save, pixels, OUT
from story import layout
from generated_cmaps import repair
import fitz
import worker
from ruby_anchors import anchors

def verify_label_rows():
    body=dict(index=3,type='text',text='割',bounds=[222,642,235,655],
              glyphs=[dict(text='割',originX=222,baseline=93.2,x=222.5,y=81.6,w=12.5,h=13)])
    label=dict(index=4,type='text',text='k',size=9,labelFont='ABCDEF+CMMI9',bounds=[224,655.7,234,664.2])
    var=dict(index=5,type='text',text='x',size=13,bounds=[216,659,223,669])
    def hit(*labels):
        return bool(anchors([body,*labels],{3},737))
    assert not hit(label,var)
    assert hit(dict(label,labelFont='Arial'),var)
    assert hit(label,dict(var,bounds=[200,659,214,669]))
    assert hit(label,dict(var,text='天'))
    assert hit(dict(label,text='kǎ'),var)
    row=[dict(label,index=i+4,text=t,size=10,labelFont='Header',bounds=[194+i*30,655.7,204+i*30,664.2])
         for i,t in enumerate(['HEX','C','J','K','V'])]
    assert not hit(*row)
    assert hit(*row[1:]) and hit(*row[:3])
    assert hit(dict(row[0],labelFont='Caption'),*row[1:])
    assert hit(dict(row[0],bounds=[194,652,204,660]),*row[1:])
    assert hit(row[0],dict(row[1],text='c'),*row[2:])

verify_label_rows()

d = fitz.open()
p = d.new_page(width=400,height=220)
p.insert_font(fontname='F',fontfile=str(ROOT/'native/fonts/NotoSansSC.ttf'))
p.insert_font(fontname='L',fontfile=str(ROOT/'native/fonts/DejaVuSans.ttf'))
p.insert_text((30,60),'春天来到了山野。',fontsize=14,fontname='F')
p.insert_text((60,46),'lai',fontsize=9,fontname='L')
d.new_page(width=400,height=220).insert_text((20,40),'Untouched sibling')
d.subset_fonts();raw=repair(d.tobytes(),generated=True);d.close()
inspection,candidates=models(raw)
original=next(m for m in candidates if m['text']=='春天来到了山野。')

def edit(text, reflow=False):
    code="import{editStyles,editSoftBreaks}from'./src/flow-style.mjs';let s='';for await(const c of process.stdin)s+=c;const{m,text}=JSON.parse(s);m.runs=editStyles(m.runs,m.text,text,m);m.softBreaks=editSoftBreaks(m.softBreaks,m.text,text);m.text=text;console.log(JSON.stringify(m));"
    m=json.loads(subprocess.check_output(['node','--input-type=module','-e',code],cwd=ROOT,input=json.dumps({'m':original,'text':text}).encode()))
    if reflow:m.update(layoutMode='reflow');m['frame'].update(width=300,height=140)
    return m

checks=[]
for text,reflow,blocked in [('春天来到了山天。',False,False),('春来到了山野。',True,True),('春天到了山野。',True,True)]:
    m=edit(text,reflow);r=layout(m)
    assert r['mappingComplete'] and not r['overflow']
    code="import{rubyConflicts}from'./src/ruby-anchors.mjs';let s='';for await(const c of process.stdin)s+=c;const v=JSON.parse(s);console.log(JSON.stringify(rubyConflicts(v.m,v.objects,v.glyphs)));"
    conflicts=json.loads(subprocess.check_output(['node','--input-type=module','-e',code],cwd=ROOT,input=json.dumps({'m':m,'objects':inspection['objects'],'glyphs':r['glyphs']}).encode()))
    assert bool(conflicts)==blocked,(text,conflicts)
    try:
        changed=save(raw,m,result=r)
        assert not blocked,'native save accepted stranded pinyin'
        assert pixels(raw,1)==pixels(changed,1)
        assert pixels(raw,clip=fitz.Rect(59,36,75,47))==pixels(changed,clip=fitz.Rect(59,36,75,47))
    except ValueError as error:
        assert blocked and '注音' in str(error),str(error)
    checks.append({'text':text,'blocked':blocked,'uiNativeAgree':True})

def decision(text):
    m=edit(text,True);r=layout(m)
    entry=dict(page=1,type='flow',sources=m['sources'],model=m,fragment=r['fragment'],ink=r['glyphs'])
    code="""import{rubyResolution}from'./src/ruby-anchors.mjs';
let s='';for await(const c of process.stdin)s+=c;
const v=JSON.parse(s);console.log(JSON.stringify(rubyResolution(v.entry,v.objects,v.models.map(model=>({model})),[])));"""
    entry['ruby']=json.loads(subprocess.check_output(['node','--input-type=module','-e',code],cwd=ROOT,
        input=json.dumps(dict(entry=entry,objects=inspection['objects'],models=candidates)).encode()))
    return entry

def commit(entry):
    return base64.b64decode(worker.run(dict(command='apply',bytes=base64.b64encode(raw).decode(),
                                           edits=[entry]))['bytes'])

def label_x(data):
    with fitz.open(stream=data,filetype='pdf') as document:
        found=document[0].search_for('lai')
        assert len(found)==1
        return found[0].x0

following=decision('春来到了山野。')
action=following['ruby']['labels'][0]
assert action['action']=='follow', action
translated=commit(following)
assert abs(label_x(translated)-label_x(raw)-action['dx'])<.25
assert pixels(raw,1)==pixels(translated,1)
for bad in [dict(action,signature='stale'),dict(action,dx=2000),dict(action,base='春')]:
    try:
        commit({**following,'ruby':{**following['ruby'],'labels':[bad]}})
        raise AssertionError('wrong target accepted')
    except ValueError as error:
        assert '注音' in str(error)
holding=decision('春天到了山野。')
assert holding['ruby']['labels'][0]['action']=='keep'
assert abs(label_x(commit(holding))-label_x(raw))<.01
try:
    commit({**holding,'ruby':{**holding['ruby'],'text':'previous text'}})
    raise AssertionError('a stale decision was applied')
except ValueError as error:
    assert '注音' in str(error)
checks.append(dict(sameLineFollows=True,deletedBaseRequiresDecision=True,rejectStale=True))

# Opening the UI hides the source paragraph in a temporary background. That
# internal operation must work, while identical public save data still rejects.
erased=copy.deepcopy(original);erased['text']=''
temporary={'page':1,'type':'flow','sources':erased['sources'],'model':erased}
background=worker.run({'command':'flow-background','bytes':base64.b64encode(raw).decode(),
                       'page':1,'edits':[temporary]})
with fitz.open(stream=base64.b64decode(background['pdf']),filetype='pdf') as d:
    assert len(d)==1 and 'lai' in d[0].get_text() and '春' not in d[0].get_text()
for flags in ({},{'preview':True,'_preview':True,'resolvedForms':True}):
    try:
        worker.run({'command':'apply','bytes':base64.b64encode(raw).decode(),
                    'edits':[{**temporary,'preview':True,'_preview':True}],**flags})
        raise AssertionError('public save flags bypassed pronunciation protection')
    except ValueError as error:
        assert '注音' in str(error),str(error)
checks.append({'openingBackgroundErasesSource':True,'publicSaveCannotBypassRubyProtection':True})
out=OUT/'deep-edit-v191-paragraphs';out.mkdir(exist_ok=True)
(out/'ruby-report.json').write_text(json.dumps({'checks':checks,'errors':[]},ensure_ascii=False,indent=2),encoding='utf8')
print(json.dumps({'checks':checks,'errors':[]}))
