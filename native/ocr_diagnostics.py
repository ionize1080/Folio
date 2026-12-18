"""Pinned RapidOCR 3.9 adapter: retain pre-filter evidence and retry line crops.
No generated text. Ambiguous alternatives require explicit review before writeback.
"""
import copy
import time
import numpy as np

SCHEMA = 1


def oriented_quad(box, tall=False, upside_down=False):
    # get_rotate_crop_image rotates tall crops CCW; follow the text's actual axes.
    q = [list(map(float,p)) for p in box]
    if tall:q = [q[1],q[2],q[3],q[0]]
    if upside_down:q = [q[2],q[3],q[0],q[1]]
    return q


def choose_candidate(original, alternate):
    a, b = original, alternate
    # Confidence alone cannot beat a longer plausible result. Keep disagreement
    # observable even when proposing the more complete candidate.
    if b['text'].strip() and b['score'] >= .65 and len(b['text']) >= max(3, len(a['text']) * 1.6) and b['score'] >= a['score'] - .18:
        return b
    if not a['text'].strip() and b['score'] >= .65:return b
    return a


def crosses_rule(crop):
    import cv2
    h,w = crop.shape[:2]
    if h < 12 or w < h * 1.5:return False
    gray=cv2.cvtColor(crop,cv2.COLOR_BGR2GRAY) if crop.ndim==3 else crop
    ink=(gray < 100).astype('uint8')
    # A cell separator spans almost the full crop height, unlike normal strokes.
    lines=cv2.morphologyEx(ink,cv2.MORPH_OPEN,np.ones((max(8,int(h*.85)),1),np.uint8))
    margin=max(3,int(h*.25))
    return bool(np.any(lines[:,margin:w-margin].sum(axis=0) >= h*.85))


def recover_slots(engine, image, region, slots, evidence):
    """Retry a missing single-glyph object in a short, verified paragraph.

    Work in the upright preview, never the rotated full-page raster. The
    detector's existing readings win. A retry must agree with a second
    padded crop and still needs review before it becomes document text.
    """
    import unicodedata
    if not region or not 1 <= len(slots) <= 8 or len(evidence) >= len(slots):
        return []
    h, w = image.shape[:2]
    x, y = region[0]
    r, b = region[2]
    if not (r > x and y > b):
        return []
    sx, sy = w/(r-x), h/(y-b)
    boxes = sorted((round((l-x)*sx), round((y-top)*sy),
                    round((right-x)*sx), round((y-bottom)*sy))
                   for l, bottom, right, top in slots)
    for i, (l,t,r,b) in enumerate(boxes):
        if (not (0 <= l < r <= w and 0 <= t < b <= h) or min(r-l,b-t) < 6 or
                max(r-l,b-t) > 1024 or not .2 <= (r-l)/(b-t) <= 2):
            return []
        if i:
            _,top,right,bottom = boxes[i-1]
            if right > l or abs((top+bottom)-(t+b)) > .65*min(bottom-top,b-t):
                return []
    missing = set(range(len(boxes)))
    for block in evidence:
        if len(block['text'].strip()) != 1:
            return []
        quad = block['quad']
        left, upper = map(min, zip(*quad))
        right, lower = map(max, zip(*quad))
        matched = [i for i, (l,t,r,b) in enumerate(boxes)
                   if left <= (l+r)/2 <= right and upper <= (t+b)/2 <= lower]
        if len(matched) != 1 or matched[0] not in missing:
            return []
        missing.remove(matched[0])
    ids = sorted(missing)
    crops = []
    for i in ids:
        l,t,r,b = boxes[i]
        crop = engine.load_img(image[t:b,l:r].copy())
        pad = max(2,round((b-t)*.12))
        crops.extend((crop, np.pad(crop, ((pad,pad),(pad,pad),(0,0)), constant_values=255)))
    try:
        result = engine.recognize_txt(crops)
    except (ValueError, RuntimeError):
        # Optional retries should never discard the original recognition.
        return []
    if not result.txts or not result.scores or len(result.txts) != len(result.scores) or len(result.txts) != len(crops):
        return []
    recovered = []
    for j,i in enumerate(ids):
        a, alt = result.txts[2*j:2*j+2]
        scores = list(map(float, result.scores[2*j:2*j+2]))
        if (a != alt or len(a) != 1 or unicodedata.category(a)[0] not in 'LN' or
                not all(.93 <= score <= 1 for score in scores)):
            continue
        l,t,r,b = boxes[i]
        quad = [[l,t],[r,t],[r,b],[l,b]]
        candidates = [dict(text=a,score=s,quad=quad,rotation=0) for s in scores]
        recovered.append(dict(text=a,confidence=min(scores),quad=quad,
            needsReview=True,reviewAccepted=False,diagnostic=dict(
                schema=SCHEMA,detectedQuad=quad,threshold=.93,reasons=['glyph-retry'],
                candidates=candidates,chosenRotation=0)))
    return recovered


def recover_line(engine, image, region, line, blocks):
    """Offer a separate, review-only transcript when the detector splits a row."""
    import unicodedata
    if not region or len(line) != 5:
        return None
    count, left, bottom, right, top = line
    if type(count) is not int or not 2 <= count <= 128:
        return None
    if len(blocks) == 1 and len(''.join(blocks[0]['text'].split())) == count:
        return None
    h, w = image.shape[:2]
    x, y = region[0]
    x1, y1 = region[2]
    if (not (x <= left < right <= x1 and y1 <= bottom < top <= y)
            or w*h > 4_000_000 or max(w, h) > 8192):
        return None
    sx, sy = w/(x1-x), h/(y-y1)
    l, t = max(0, int((left-x)*sx)-2), max(0, int((y-top)*sy)-2)
    r, b = min(w, int((right-x)*sx)+3), min(h, int((y-bottom)*sy)+3)
    if b-t < 9 or b-t > 1024 or not .6 <= (r-l)/(b-t) <= 80:
        return None
    try:
        data = engine.load_img(image)
        tight = data[t:b, l:r].copy()
        pad = max(2, round((b-t)*.13))
        padded = np.pad(tight, ((pad,pad), (pad,pad), (0,0)), constant_values=255)
        crops = [tight, padded]
        if data.shape != tight.shape and (data.shape != padded.shape or not np.array_equal(data,padded)):
            crops.insert(0, data)
        result = engine.recognize_txt(crops)
        if len(result.txts) != len(crops) or len(result.scores) != len(crops):
            return None
        votes = {}
        for value, score in zip(result.txts, result.scores):
            text = value.strip()
            if (not .9 <= float(score) <= 1 or len(text) > 256
                    or len(''.join(text.split())) != count or
                    any(c not in ' \u3000' and unicodedata.category(c)[0] in 'CMZ' for c in text)):
                continue
            votes.setdefault(text, []).append(float(score))
    except (AttributeError, TypeError, ValueError, RuntimeError, ArithmeticError):
        # A failed optional pass must leave the detector's readings intact.
        return None
    for text, scores in votes.items():
        if len(scores) >= 2:
            return dict(text=text, confidence=min(scores), agreements=len(scores),
                        needsReview=True, quad=[[left,top],[right,top],[right,bottom],[left,bottom]])
    return None


def recognize_with_evidence(engine, image):
    from rapidocr.utils.process_img import map_boxes_to_original
    started=time.perf_counter()
    ori=engine.load_img(image);img,op=engine.preprocess_img(ori)
    det,cls,rec,crops=engine.run_ocr_steps(img,op)
    if det.boxes is None:return [], {'detected':0,'retried':0,'seconds':time.perf_counter()-started}
    boxes=map_boxes_to_original(det.boxes.copy(),copy.deepcopy(op),*ori.shape[:2])
    texts=list(rec.txts or []);scores=list(rec.scores or []);classes=cls.cls_res or []
    outputs=[];retried=0
    for i,box in enumerate(boxes):
        label,score=classes[i] if i<len(classes) else ('0',0)
        rotated='180' in str(label) and score > engine.text_cls.cls_thresh
        initial={'text':str(texts[i]) if i<len(texts) else '', 'score':float(scores[i]) if i<len(scores) else 0., 'rotation':180 if rotated else 0}
        candidates=[initial];chosen=initial;reasons=[];crop=crops[i] if i<len(crops) else None
        if not initial['text'].strip():reasons.append('empty')
        elif initial['score'] < engine.text_score:reasons.append('filtered-low-score')
        ratio=crop.shape[1]/max(1,crop.shape[0]) if crop is not None else 1
        if ratio > 5 and len(initial['text'].strip()) < ratio*.45:reasons.append('short-result')
        if crop is not None and crosses_rule(crop):reasons.append('cross-cell-rule')
        # Retry inverted classifications as well as empty/short/low results. Each
        # crop is bounded and detection is never repeated for this comparison.
        if crop is not None and (rotated or reasons or float(score)<.8):
            other_rotation=0 if rotated else 180
            other=crop if not other_rotation else np.rot90(crop,2).copy()
            alt=engine.recognize_txt([other]);retried+=1
            candidate={'text':str((alt.txts or [''])[0]),'score':float((alt.scores or [0])[0]),'rotation':other_rotation}
            candidates.append(candidate);chosen=choose_candidate(initial,candidate)
            if candidate['text'] != initial['text'] and candidate['score'] >= .65:
                reasons.append('direction-conflict')
        width=max(np.linalg.norm(box[0]-box[1]),np.linalg.norm(box[2]-box[3]))
        height=max(np.linalg.norm(box[0]-box[3]),np.linalg.norm(box[1]-box[2]))
        tall=int(height)/max(1,int(width)) >= 1.5
        for c in candidates:c['quad']=oriented_quad(box,tall,c['rotation']==180)
        outputs.append({'text':chosen['text'],'confidence':chosen['score'],'quad':chosen['quad'],
                        'needsReview':bool(reasons),'reviewAccepted':False,
                        'diagnostic':{'schema':SCHEMA,'detectedQuad':box.tolist(),'classifier':{'label':str(label),'score':float(score)},
                                      'threshold':float(engine.text_score),'reasons':reasons,'candidates':candidates,
                                      'chosenRotation':chosen['rotation']}})
    return outputs, {'detected':len(boxes),'retried':retried,'seconds':time.perf_counter()-started,
                     'stages':{'detect':float(det.elapse or 0),'classify':float(cls.elapse or 0),'recognize':float(rec.elapse or 0)}}
