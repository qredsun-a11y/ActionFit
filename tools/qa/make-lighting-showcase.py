# -*- coding: utf-8 -*-
"""把真机光影终验四张截图裁掉空白、拼成 2x2 最终效果图（放大角色占比）。"""
from PIL import Image, ImageDraw, ImageFont

SRC = {
    'male_full': 'G:/tmp/light-male-full.png',
    'male_close': 'G:/tmp/light-male-close.png',
    'female_full': 'G:/tmp/light-female-full.png',
    'female_close': 'G:/tmp/light-female-close.png',
}
OUT = 'G:/StudyS/TraeGame/character-lighting-final.png'
BG = (35, 40, 56)  # 舞台背景 #232838


def crop_subject(im, pad_ratio=0.10, y_max_ratio=0.88):
    """检测与背景色差异大的像素包围盒，裁掉两侧空白，保留角色主体。"""
    w, h = im.size
    px = im.load()
    y_max = int(h * y_max_ratio)
    step = 4  # 降采样加速
    minx, miny, maxx, maxy = w, h, 0, 0
    for y in range(0, y_max, step):
        for x in range(0, w, step):
            r, g, b = px[x, y]
            if max(abs(r - BG[0]), abs(g - BG[1]), abs(b - BG[2])) > 42:
                if x < minx: minx = x
                if x > maxx: maxx = x
                if y < miny: miny = y
                if y > maxy: maxy = y
    if maxx <= minx or maxy <= miny:
        return im
    padx = int((maxx - minx) * pad_ratio)
    pady = int((maxy - miny) * pad_ratio)
    box = (max(0, minx - padx), max(0, miny - pady),
           min(w, maxx + padx), min(h, maxy + pady))
    return im.crop(box)


def fit(im, size):
    """等比缩放塞进 size，居中留边。"""
    tw, th = size
    im = im.copy()
    im.thumbnail((tw, th), Image.LANCZOS)
    canvas = Image.new('RGB', size, BG)
    canvas.paste(im, ((tw - im.width) // 2, (th - im.height) // 2))
    return canvas


def font(size):
    for p in ('C:/Windows/Fonts/msyh.ttc', 'C:/Windows/Fonts/msyhbd.ttc'):
        try:
            return ImageFont.truetype(p, size)
        except Exception:
            pass
    return ImageFont.load_default()


def strip_bottom_bar(im):
    """去掉真机截图底部的深色导航条（整行接近纯色且明显暗于舞台）。"""
    w, h = im.size
    px = im.load()
    cut = h
    for y in range(h - 1, int(h * 0.6), -1):
        # 取一行三个采样点，若整行都是近黑/纯色条则继续上移裁切点
        samples = [px[x, y] for x in (w // 4, w // 2, 3 * w // 4)]
        dark = all(max(s) < 30 for s in samples)
        uniform = max(max(s) for s in samples) - min(min(s) for s in samples) < 8
        if dark or uniform:
            cut = y
        else:
            break
    return im.crop((0, 0, w, cut)) if cut < h else im


imgs = {k: crop_subject(strip_bottom_bar(Image.open(v).convert('RGB'))) for k, v in SRC.items()}
for k, v in imgs.items():
    print(k, v.size)

CELL_W, CELL_H = 660, 860
TITLE_H = 54
GAP = 16
PAD = 24
f_title = font(30)
f_sub = font(20)

# 每行：全身格 + 头部格
rows = [
    ('male_full', 'male_close', '男性角色 · 全身 / 头部'),
    ('female_full', 'female_close', '女性角色 · 全身 / 头部'),
]
W = PAD * 2 + CELL_W * 2 + GAP
H = PAD * 2 + (TITLE_H + CELL_H) * 2 + GAP
out = Image.new('RGB', (W, H), (20, 24, 38))
d = ImageDraw.Draw(out)

for ri, (fk, ck, row_title) in enumerate(rows):
    y0 = PAD + ri * (TITLE_H + CELL_H + GAP)
    d.text((PAD, y0), row_title, fill=(255, 200, 130), font=f_title)
    yy = y0 + TITLE_H
    out.paste(fit(imgs[fk], (CELL_W, CELL_H)), (PAD, yy))
    out.paste(fit(imgs[ck], (CELL_W, CELL_H)), (PAD + CELL_W + GAP, yy))
    d.text((PAD + 12, yy + 12), '全身', fill=(230, 236, 250), font=f_sub)
    d.text((PAD + CELL_W + GAP + 12, yy + 12), '头部近景', fill=(230, 236, 250), font=f_sub)

out.save(OUT, quality=92)
print('saved', OUT, out.size)
