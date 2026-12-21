"""compress-glb-textures.py —— GLB 内嵌贴图降采样，减小文件体积
用法: python tools/compress-glb-textures.py <in.glb> <out.glb> [maxTexSize=512]
说明: 3D 生成服务输出的 GLB 贴图常是 2K~4K，真机用不到；降到 512 足够。
      重写 bufferView 布局，几何/动画数据原样保留。
"""
import sys, json, struct, io
from PIL import Image

def main():
    src, dst = sys.argv[1], sys.argv[2]
    max_size = int(sys.argv[3]) if len(sys.argv) > 3 else 512
    raw = open(src, 'rb').read()
    magic, ver, total = struct.unpack_from('<III', raw, 0)
    assert magic == 0x46546C67, 'not GLB'
    off = 12
    json_chunk = bin_chunk = None
    while off < total:
        clen, ctype = struct.unpack_from('<II', raw, off)
        data = raw[off + 8: off + 8 + clen]
        if ctype == 0x4E4F534A:
            json_chunk = data
        elif ctype == 0x004E4942:
            bin_chunk = data
        off += 8 + clen
    gltf = json.loads(json_chunk.decode('utf-8'))
    bvs = gltf.get('bufferViews', [])
    imgs = gltf.get('images', [])

    # 统计哪些 bufferView 是图片专用（无 accessor 引用）
    used_by_accessor = {a.get('bufferView') for a in gltf.get('accessors', []) if 'bufferView' in a}
    img_bv = {}
    for i, im in enumerate(imgs):
        if 'bufferView' in im:
            img_bv.setdefault(im['bufferView'], []).append(i)

    # 重建 BIN
    new_bvs = []
    segments = []
    cursor = 0
    stats = []
    for idx, bv in enumerate(bvs):
        o, l = bv.get('byteOffset', 0), bv['byteLength']
        data = bin_chunk[o:o + l]
        if idx in img_bv and idx not in used_by_accessor and len(img_bv[idx]) == 1:
            i = img_bv[idx][0]
            try:
                im = Image.open(io.BytesIO(data))
                w, h = im.size
                if max(w, h) > max_size:
                    r = max_size / max(w, h)
                    im = im.resize((max(1, int(w * r)), max(1, int(h * r))), Image.LANCZOS)
                buf = io.BytesIO()
                has_alpha = im.mode in ('RGBA', 'LA') or (im.mode == 'P' and 'transparency' in im.info)
                if has_alpha:
                    im.save(buf, 'PNG', optimize=True)
                    mime = 'image/png'
                else:
                    im.convert('RGB').save(buf, 'JPEG', quality=85)
                    mime = 'image/jpeg'
                data = buf.getvalue()
                imgs[i]['mimeType'] = mime
                stats.append(f'img{i}: {w}x{h} {l//1024}K -> {im.size[0]}x{im.size[1]} {len(data)//1024}K')
            except Exception as e:
                stats.append(f'img{i}: keep ({e})')
        pad = (4 - len(data) % 4) % 4
        segments.append(data + b'\x00' * pad)
        nb = dict(bv)
        nb['byteOffset'] = cursor
        nb['byteLength'] = len(data)
        new_bvs.append(nb)
        cursor += len(data) + pad

    gltf['bufferViews'] = new_bvs
    gltf['buffers'][0]['byteLength'] = cursor
    new_json = json.dumps(gltf, separators=(',', ':')).encode('utf-8')
    jpad = (4 - len(new_json) % 4) % 4
    new_json += b' ' * jpad
    new_bin = b''.join(segments)
    total_new = 12 + 8 + len(new_json) + 8 + len(new_bin)
    with open(dst, 'wb') as f:
        f.write(struct.pack('<III', 0x46546C67, 2, total_new))
        f.write(struct.pack('<II', len(new_json), 0x4E4F534A))
        f.write(new_json)
        f.write(struct.pack('<II', len(new_bin), 0x004E4942))
        f.write(new_bin)
    import os
    print('\n'.join(stats) or '(no textures)')
    print(f'{os.path.getsize(src)//1024}K -> {os.path.getsize(dst)//1024}K')

if __name__ == '__main__':
    main()
