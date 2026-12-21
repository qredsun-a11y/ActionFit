"""把六张头模视图拼成一张带标题的 PNG。"""
from PIL import Image, ImageDraw, ImageFont

# (gender, view, label, crop_top_ratio) —— 背面视角头部偏高，须从更高处起裁
views = [
    ('male','front','男性 · 正面', 0.24),
    ('male','side','男性 · 侧面', 0.24),
    ('male','back','男性 · 背面', 0.12),
    ('female','front','女性 · 正面', 0.24),
    ('female','side','女性 · 侧面', 0.24),
    ('female','back','女性 · 背面', 0.12),
]
srcs=[]
for g,v,label,ctop in views:
    im=Image.open('G:/tmp/exp-%s-%s.png'%(g,v)).convert('RGB')
    srcs.append((im,label,ctop))

# 每格：裁掉上方大片空白，聚焦头部+肩部，然后缩放到统一尺寸
CELL_W, CELL_H = 340, 470
HEADER = 64
GAP = 12
cols, rows = 3, 2
canvas = Image.new('RGB', (GAP+(CELL_W+GAP)*cols, HEADER+GAP+(CELL_H+GAP)*rows), (24,28,40))
d = ImageDraw.Draw(canvas)

# 字体
def font(sz):
    for p in ['C:/Windows/Fonts/msyh.ttc','C:/Windows/Fonts/simhei.ttf','C:/Windows/Fonts/arial.ttf']:
        try: return ImageFont.truetype(p, sz)
        except: pass
    return ImageFont.load_default()

title_f = font(26); label_f = font(20)
d.text((GAP+8, 16), '机甲角色头模 · 六视图（发型匹配版）', fill=(230,236,248), font=title_f)

for idx,(im,label,ctop) in enumerate(srcs):
    W,H = im.size
    # 头在画面下半部：背面头部更高，用每视图自己的 ctop
    top = int(H*ctop); bot = int(H*0.99)
    crop = im.crop((0, top, W, bot))
    # 等比缩放填满 cell（保持比例，居中）
    cw, ch = crop.size
    scale = min(CELL_W/cw, CELL_H/ch)
    nw, nh = int(cw*scale), int(ch*scale)
    crop = crop.resize((nw,nh), Image.LANCZOS)
    x0 = GAP + (idx%cols)*(CELL_W+GAP) + (CELL_W-nw)//2
    y0 = HEADER + GAP + (idx//cols)*(CELL_H+GAP) + (CELL_H-nh)//2
    canvas.paste(crop, (x0,y0))
    # 标签条
    lx = GAP + (idx%cols)*(CELL_W+GAP)
    ly = HEADER + GAP + (idx//cols)*(CELL_H+GAP) + CELL_H - 32
    d.rectangle([lx, ly, lx+CELL_W, ly+32], fill=(18,22,32))
    d.text((lx+10, ly+5), label, fill=(210,220,240), font=label_f)

out='G:/StudyS/TraeGame/head-model-views.png'
canvas.save(out)
print('saved', out, canvas.size)
