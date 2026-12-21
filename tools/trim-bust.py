"""trim-bust.py —— 裁掉生成头模的脖子及以下部分，只保留头部。
用法: python tools/trim-bust.py <in.glb> <out.glb> <cutWorldY>
坐标: node 绕 X +90°，worldY = -localZ。删除三角形中心 worldY < cut 的部分。
"""
import sys, json, struct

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

def main(src, dst, cut):
    gltf, bc = read_glb(src)
    pr = gltf['meshes'][0]['primitives'][0]
    accs, bvs = gltf['accessors'], gltf['bufferViews']
    pa = accs[pr['attributes']['POSITION']]; pbv = bvs[pa['bufferView']]
    base = pbv.get('byteOffset',0) + pa.get('byteOffset',0); step = pbv.get('byteStride',12)
    n = pa['count']
    # read all indices
    ia = accs[pr['indices']]; ibv = bvs[ia['bufferView']]
    ibase = ibv.get('byteOffset',0) + ia.get('byteOffset',0); icnt = ia['count']
    ict = ia.get('componentType',5125)
    ifmt = '<I' if ict==5125 else ('<H' if ict==5123 else '<I'); isz = 4 if ict==5125 else 2
    idx = [struct.unpack_from(ifmt, bc, ibase+k*isz)[0] for k in range(icnt)]
    # worldY = -localZ per vertex
    wy = [ -struct.unpack_from('<f', bc, base+i*step+8)[0] for i in range(n) ]
    kept = []
    for k in range(0, len(idx), 3):
        a,b,c = idx[k], idx[k+1], idx[k+2]
        cy = (wy[a]+wy[b]+wy[c])/3
        if cy >= cut:
            kept.extend([a,b,c])
    # write new index buffer (u32)
    new_idx = struct.pack('<'+'I'*len(kept), *kept)
    # append to buffer
    off = len(bc); bc.extend(new_idx)
    pad = (4-len(new_idx)%4)%4; bc.extend(b'\x00'*pad)
    bv = {'buffer':0,'byteOffset':off,'byteLength':len(new_idx),'target':34963}
    gltf['bufferViews'].append(bv); bi = len(gltf['bufferViews'])-1
    accs.append({'bufferView':bi,'componentType':5125,'count':len(kept),'type':'SCALAR'})
    pr['indices'] = len(accs)-1
    gltf['buffers'][0]['byteLength'] = len(bc)
    write_glb(dst, gltf, bc)
    print(f'[trim] cut worldY<{cut}: kept {len(kept)//3}/{icnt//3} tris -> {dst}')

if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2], float(sys.argv[3]))
