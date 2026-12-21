"""trim-newhead.py —— 用 A 方案的"抛物线裁剪"思路修 new_head.glb 底部。

坐标: node 绕 X +90°，worldY = -localZ, worldX = localX, worldZ = localY。

抛物线裁剪面: cut(x) = center + side * x^2
  - 中心切得低 → 完整保留下巴尖（worldY≈0.10）
  - 两侧切得高 → 收敛张开的灰白 collar 与发壳下缘

用法:
  python tools/trim-newhead.py <in.glb> <out.glb> --center 0.06 --side 1.2
"""
import sys, json, struct, argparse

def read_glb(path):
    raw = open(path, 'rb').read()
    magic, ver, total = struct.unpack_from('<III', raw, 0)
    assert magic == 0x46546C67
    off = 12; jc = bc = None
    while off < total:
        clen, ctype = struct.unpack_from('<II', raw, off)
        data = raw[off+8:off+8+clen]
        if ctype == 0x4E4F534A: jc = data
        elif ctype == 0x004E4942: bc = data
        off += 8 + clen
    return json.loads(jc.decode('utf-8')), bytearray(bc)

def write_glb(path, gltf, bc):
    nj = json.dumps(gltf, separators=(',', ':')).encode('utf-8')
    nj += b' ' * ((4 - len(nj) % 4) % 4)
    bc = bytes(bc); bc += b'\x00' * ((4 - len(bc) % 4) % 4)
    total = 12 + 8 + len(nj) + 8 + len(bc)
    with open(path, 'wb') as f:
        f.write(struct.pack('<III', 0x46546C67, 2, total))
        f.write(struct.pack('<II', len(nj), 0x4E4F534A)); f.write(nj)
        f.write(struct.pack('<II', len(bc), 0x004E4942)); f.write(bc)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('src'); ap.add_argument('dst')
    ap.add_argument('--center', type=float, default=0.06)
    ap.add_argument('--side', type=float, default=1.2)
    a = ap.parse_args()

    gltf, bc = read_glb(a.src)
    accs, bvs = gltf['accessors'], gltf['bufferViews']
    total_kept = total_tri = 0
    for pr in gltf['meshes'][0]['primitives']:
        pa = accs[pr['attributes']['POSITION']]; pbv = bvs[pa['bufferView']]
        base = pbv.get('byteOffset', 0) + pa.get('byteOffset', 0); step = pbv.get('byteStride', 12)
        n = pa['count']
        ia = accs[pr['indices']]; ibv = bvs[ia['bufferView']]
        ibase = ibv.get('byteOffset', 0) + ia.get('byteOffset', 0); icnt = ia['count']
        ict = ia.get('componentType', 5125)
        ifmt = '<I' if ict == 5125 else ('<H' if ict == 5123 else '<I'); isz = 4 if ict == 5125 else 2
        idx = [struct.unpack_from(ifmt, bc, ibase + k*isz)[0] for k in range(icnt)]
        wx = [struct.unpack_from('<f', bc, base + i*step + 0)[0] for i in range(n)]
        wy = [-struct.unpack_from('<f', bc, base + i*step + 8)[0] for i in range(n)]
        kept = []
        for k in range(0, len(idx), 3):
            i0, i1, i2 = idx[k], idx[k+1], idx[k+2]
            cx = (wx[i0] + wx[i1] + wx[i2]) / 3
            cy = (wy[i0] + wy[i1] + wy[i2]) / 3
            cut = a.center + a.side * cx * cx
            if cy >= cut:
                kept.extend([i0, i1, i2])
        new_idx = struct.pack('<' + 'I'*len(kept), *kept)
        off = len(bc); bc.extend(new_idx)
        pad = (4 - len(new_idx) % 4) % 4; bc.extend(b'\x00'*pad)
        bv = {'buffer': 0, 'byteOffset': off, 'byteLength': len(new_idx), 'target': 34963}
        gltf['bufferViews'].append(bv); bi = len(gltf['bufferViews']) - 1
        accs.append({'bufferView': bi, 'componentType': 5125, 'count': len(kept), 'type': 'SCALAR'})
        pr['indices'] = len(accs) - 1
        total_kept += len(kept)//3; total_tri += icnt//3
    gltf['buffers'][0]['byteLength'] = len(bc)
    write_glb(a.dst, gltf, bc)
    print(f'[trim-newhead] center={a.center} side={a.side} kept {total_kept}/{total_tri} tris -> {a.dst}')

if __name__ == '__main__':
    main()
