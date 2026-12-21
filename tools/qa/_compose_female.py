"""把女性头像四视图拼成一张带标题的 PNG。"""
from PIL import Image, ImageDraw, ImageFont

views = [
    ('front','女性 · 正面', 0.24),
    ('front3q','女性 · 正面 3/4', 0.24),
    ('side','女性 · 侧面', 0.24),
    ('back','女性 · 背面', 0.12),
]
srcs=[(Image.open('G:/tmp/female-avatar-%s.png'%v).convert('RGB'),label,ctop) for v,label,ctop in views]

CELL_W, CELL_H = 400, 470
HEADER = 64
GAP = 12
cols, rows = 2, 2
canvas = Image.new('RGB', (GAP+(CELL_W+GAP)*cols, HEADER+GAP+(CELL_H+GAP)*rows), (24,28,40))
d = ImageDraw.Draw(canvas)

def font(sz):
    for p in ['C:/Windows/Fonts/msyh.ttc','C:/Windows/Fonts/simhei.ttf','C:/Windows/Fonts/arial.ttf']:
        try: return ImageFont.truetype(p, sz)
        except: pass
    return ImageFont.load_default()

title_f = font(26); label_f = font(20)
d.text((GAP+8, 16), '女性角色头像 · 四视图', fill=(230,236,248), font=title_f)

for idx,(im,label,ctop) in enumerate(srcs):
    W,H = im.size
    crop = im.crop((0, int(H*ctop), W, int(H*0.99)))
    cw,ch = crop.size
    scale = min(CELL_W/cw, CELL_H/ch)
    nw,nh = int(cw*scale), int(ch*scale)
    crop = crop.resize((nw,nh), Image.LANCZOS)
    x0 = GAP+(idx%cols)*(CELL_W+GAP)+(CELL_W-nw)//2
    y0 = HEADER+GAP+(idx//cols)*(CELL_H+GAP)+(CELL_H-nh)//2
    canvas.paste(crop,(x0,y0))
    lx = GAP+(idx%cols)*(CELL_W+GAP)
    ly = HEADER+GAP+(idx//cols)*(CELL_H+GAP)+CELL_H-32
    d.rectangle([lx,ly,lx+CELL_W,ly+32], fill=(18,22,32))
    d.text((lx+10,ly+5), label, fill=(210,220,240), font=label_f)

out='G:/StudyS/TraeGame/female-avatar.png'
canvas.save(out)
print('saved', out, canvas.size)
