"""clip-glb-mesh.py —— GLB 网格按局部 Y 裁切（去掉头模型的脖子/底座残留）
用法:
  python tools/clip-glb-mesh.py <in.glb> <out.glb> --cut=0.30   # 裁掉 Y < min+0.30*range 的三角面
  python tools/clip-glb-mesh.py <in.glb> <out.glb> --dry        # 只打印各 primitive 的 Y 分布
说明: 只过滤索引三角形（质心低于裁切线的丢弃），顶点/法线/UV/贴图原样保留。
"""
import sys, json, struct, io

def read_glb(path):
    raw = open(path, 'rb').read()
    magic, ver, total = struct.unpack_from('<III', raw, 0)
    assert magic == 0x46546C67, 'not GLB'
    off = 12; jc = bc = None
    while off < total:
        clen, ctype = struct.unpack_from('<II', raw, off)
        data = raw[off + 8: off + 8 + clen]
        if ctype == 0x4E4F534A: jc = data
        elif ctype == 0x004E4942: bc = data
        off += 8 + clen
    return json.loads(jc.decode('utf-8')), bc

def write_glb(path, gltf, bin_chunk):
    new_json = json.dumps(gltf, separators=(',', ':')).encode('utf-8')
    new_json += b' ' * ((4 - len(new_json) % 4) % 4)
    total = 12 + 8 + len(new_json) + 8 + len(bin_chunk)
    with open(path, 'wb') as f:
        f.write(struct.pack('<III', 0x46546C67, 2, total))
        f.write(struct.pack('<II', len(new_json), 0x4E4F534A)); f.write(new_json)
        f.write(struct.pack('<II', len(bin_chunk), 0x004E4942)); f.write(bin_chunk)

def comp_size(ct):
    return {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}[ct]

def main():
    src, dst = sys.argv[1], sys.argv[2]
    args = {a.split('=')[0].lstrip('-'): a.split('=')[1] for a in sys.argv[3:] if '=' in a}
    dry = '--dry' in sys.argv[3:]
    gltf, bc = read_glb(src)
    bvs = gltf['bufferViews']; accs = gltf['accessors']

    def bv_data(bv):
        o, l = bv.get('byteOffset', 0), bv['byteLength']
        return bc[o:o + l]

    # 收集每个 primitive 的 positions Y 范围 + 需要过滤的索引 bufferView
    plans = []   # (idx_acc_idx, y_cut_absolute, tri_total, ...)
    for mesh in gltf.get('meshes', []):
        for pi, prim in enumerate(mesh.get('primitives', [])):
            if 'indices' not in prim: continue
            pa = accs[prim['attributes']['POSITION']]
            ia = accs[prim['indices']]
            pbv = bvs[pa['bufferView']]
            pos = bv_data(pbv)
            cs = comp_size(pa['componentType']); n = pa['count']
            import struct as st
            ys = []
            fmt = 'f' if pa['componentType'] == 5126 else 'e'
            stride = pa.get('byteOffset', 0)
            base = pbv.get('byteOffset', 0) + pa.get('byteOffset', 0)
            step = pbv.get('byteStride', cs * 3)
            for i in range(n):
                ys.append(st.unpack_from('<' + fmt, bc, base + i * step + 4)[0])  # Y 分量
            ymin, ymax = min(ys), max(ys)
            hist = [0] * 10
            for y in ys:
                k = min(9, max(0, int((y - ymin) / (ymax - ymin + 1e-9) * 10)))
                hist[k] += 1
            plans.append({'mesh': mesh.get('name', '?'), 'pi': pi,
                          'idx_acc': prim['indices'], 'pos_acc': prim['attributes']['POSITION'],
                          'ymin': ymin, 'ymax': ymax, 'hist': hist, 'verts': n})
            print(f"mesh[{mesh.get('name','?')}].prim{pi}: verts={n} Y=[{ymin:.3f},{ymax:.3f}] hist={hist}")

    if dry: return

    frac = float(args.get('cut', '0.30'))
    # 逐 primitive 过滤索引（按三角形质心 Y 丢弃）
    new_bvs = [dict(bv) for bv in bvs]
    segments = [None] * len(bvs)     # None = 原样拷贝
    for pl in plans:
        cut = pl['ymin'] + frac * (pl['ymax'] - pl['ymin'])
        ia = accs[pl['idx_acc']]
        ibv = bvs[ia['bufferView']]
        raw_idx = bv_data(ibv)
        cs = comp_size(ia['componentType'])
        fmtc = {2: 'H', 4: 'I'}[cs]
        cnt = ia['count']
        idx = list(struct.unpack('<' + fmtc * cnt, raw_idx[:cs * cnt]))
        # 位置取 Y
        pa = accs[pl['pos_acc']]; pbv = bvs[pa['bufferView']]
        base = pbv.get('byteOffset', 0) + pa.get('byteOffset', 0)
        step = pbv.get('byteStride', 12)
        def vy(i):
            return struct.unpack_from('<f', bc, base + i * step + 4)[0]
        kept = []
        for t in range(0, cnt - 2, 3):
            a, b, c = idx[t], idx[t + 1], idx[t + 2]
            if (vy(a) + vy(b) + vy(c)) / 3.0 >= cut:
                kept.extend((a, b, c))
        nb = struct.pack('<' + fmtc * len(kept), *kept)
        segments[ia['bufferView']] = nb
        # 更新 accessor count（索引个数）
        ia['count'] = len(kept)
        print(f"  cut<{cut:.3f}: tris {cnt//3} -> {len(kept)//3}")

    # 重建 BIN（4 字节对齐；byteLength 是数据本体长度，不含对齐填充）
    cursor = 0
    out = []
    for i, bv in enumerate(bvs):
        data = segments[i] if segments[i] is not None else bv_data(bv)
        pad = (4 - len(data) % 4) % 4
        out.append(data + b'\x00' * pad)
        new_bvs[i]['byteOffset'] = cursor
        new_bvs[i]['byteLength'] = len(data)
        cursor += len(data) + pad
    gltf['bufferViews'] = new_bvs
    gltf['buffers'][0]['byteLength'] = cursor
    write_glb(dst, gltf, b''.join(out))
    import os
    print(f"{os.path.getsize(src)//1024}K -> {os.path.getsize(dst)//1024}K")

if __name__ == '__main__':
    main()
