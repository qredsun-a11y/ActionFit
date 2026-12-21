"""build-head-glb.py —— 给 new_head.glb 内嵌后脑勺发壳，并生成女性版头模型。

设计：
  后脑勺 = 竖向卵形发壳（上部压扁、下部拉长插进高领），作为 mesh 的新 primitive，
  材质克隆原立体头发参数（深藏蓝烤漆），不依赖原贴图图集避免 UV 花斑。GLB 自带封闭后脑。

用法：
  python tools/build-head-glb.py rebuild <原始new_head.glb> <out.glb>   # 从原始备份重建最终发壳
  python tools/build-head-glb.py female <补好的new_head.glb> <out.glb>
  （backhead / shiftback / refine 为历史中间模式，保留兼容，一般用 rebuild）
"""
import sys, json, struct, math

# ============================================================
# 封闭实心头骨微调常量（毫米级调节只改这里）
# local 轴：X=左右；Y=前后(+朝脸)；Z=上下(+向下，因为 node 绕 X +90°)
# 世界映射(头骨局部)：local X→world X, local Y→world +Z(前), local Z→world -Y(上)
# 一个水密卵形头骨填满原凹壳、遮住白眼球，顶部藏进头发、底部收窄成后颈插进高领。
# ============================================================
# 后脑壳：纯色 PBR（与正面立体刘海同款烤漆深蓝），无贴图、无顶点色、无条纹 shader。
# 发束层次改由「独立低多边形立体发束子网格」提供（见 STRANDS 配置）。
SHELL_POSITION    = (0.0, -0.155, -0.39)  # 头骨中心 (x, y前后, z上下)；y 略前移嵌入刘海
SHELL_SCALE       = (0.34, 0.30, 0.43)    # 半径 (x宽, y前后, z上下=纵向卵形)
SHELL_TOP_FLATTEN = 0.86                 # 上半部(local z<0)纵向压缩减小→顶部抬高，完全嵌入刘海最高点
SHELL_NECK_TAPER  = 0.65                 # 下半部(local z>0)X半径收窄加大→下缘顺滑收窄至后颈发际线，不鼓泳帽
SHELL_SEG_U, SHELL_SEG_V = 64, 40         # 纯色壳无需超高细分
# 发束几何起伏：关闭（消除竖向条纹/西瓜纹），层次交给 STRANDS
SHELL_HAIR_AMP    = 0.0
SHELL_HAIR_TILT   = 0.0
SHELL_HAIR_IRREG  = 0.0
SHELL_HAIR_GROOVES = 0
# 材质：sRGB 0x17294a → linear（Three.js 内部把 hex 转线性）
SHELL_COLOR_LINEAR = (0.00857, 0.02217, 0.06848, 1.0)  # 0x17294a 深藏蓝烤漆
SHELL_ROUGHNESS  = 0.38
SHELL_METALLIC   = 0.08
SHELL_DOUBLE_SIDED = True

# 立体发束子网格：在发旋处与后颈收尾处各放水滴/锥形发束，顺发流向后(局部 -y)下(局部 +z)微翘。
# 每项: (base(x,y,z), direction(x,y,z), length, rmax, upturn)
#   base 落在后脑壳表面；direction 为发流方向(向后下)；upturn 让发尖微微上翘(局部 -z)。
STRANDS = [
    # 发旋顶部两绺（贴着壳面从顶点向后下方分绺，发尖微翘）
    (( 0.10, -0.30, -0.70), ( 0.05, -0.80,  0.60), 0.34, 0.048, 0.016),
    ((-0.10, -0.30, -0.70), (-0.05, -0.80,  0.60), 0.34, 0.048, 0.016),
    # 后颈收尾一绺
    (( 0.00, -0.36, -0.02), ( 0.00, -0.50,  0.87), 0.24, 0.042, 0.012),
]
STRAND_SEG, STRAND_RINGS = 7, 7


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
    return json.loads(jc.decode('utf-8')), bytearray(bc)

def write_glb(path, gltf, bc):
    nj = json.dumps(gltf, separators=(',', ':')).encode('utf-8')
    nj += b' ' * ((4 - len(nj) % 4) % 4)
    bc = bytes(bc)
    bc += b'\x00' * ((4 - len(bc) % 4) % 4)
    total = 12 + 8 + len(nj) + 8 + len(bc)
    with open(path, 'wb') as f:
        f.write(struct.pack('<III', 0x46546C67, 2, total))
        f.write(struct.pack('<II', len(nj), 0x4E4F534A)); f.write(nj)
        f.write(struct.pack('<II', len(bc), 0x004E4942)); f.write(bc)

def append_primitive(gltf, bc, positions, normals, uvs, indices, material_idx, colors=None):
    """把一个 primitive 的顶点数据追加到 GLB 末尾，返回 primitive dict。
    colors 可选：逐顶点 RGB 线性值（COLOR_0），材质需设置 vertexColors。"""
    def add_bv(data, target=None):
        off = len(bc)
        bc.extend(data)
        pad = (4 - len(data) % 4) % 4
        bc.extend(b'\x00' * pad)
        bv = {'buffer': 0, 'byteOffset': off, 'byteLength': len(data)}
        if target is not None: bv['target'] = target
        gltf['bufferViews'].append(bv)
        return len(gltf['bufferViews']) - 1

    def add_acc(data, comp_type, count, typ, target=None, mins=None, maxs=None):
        bvi = add_bv(data, target)
        acc = {'bufferView': bvi, 'componentType': comp_type, 'count': count, 'type': typ}
        if mins is not None: acc['min'] = mins
        if maxs is not None: acc['max'] = maxs
        gltf['accessors'].append(acc)
        return len(gltf['accessors']) - 1

    pos_f = struct.pack('<' + 'f' * (len(positions) * 3), *[v for p in positions for v in p])
    nrm_f = struct.pack('<' + 'f' * (len(normals) * 3), *[v for n in normals for v in n])
    uv_f  = struct.pack('<' + 'f' * (len(uvs) * 2), *[v for u in uvs for v in u])
    idx_u32 = struct.pack('<' + 'I' * len(indices), *indices)
    mins = [min(p[i] for p in positions) for i in range(3)]
    maxs = [max(p[i] for p in positions) for i in range(3)]
    pa = add_acc(pos_f, 5126, len(positions), 'VEC3', 34962, mins, maxs)
    na = add_acc(nrm_f, 5126, len(normals), 'VEC3', 34962)
    ua = add_acc(uv_f, 5126, len(uvs), 'VEC2', 34962)
    attrs = {'POSITION': pa, 'NORMAL': na, 'TEXCOORD_0': ua}
    if colors is not None:
        col_f = struct.pack('<' + 'f' * (len(colors) * 3), *[v for c in colors for v in c])
        ca = add_acc(col_f, 5126, len(colors), 'VEC3', 34962)
        attrs['COLOR_0'] = ca
    ia = add_acc(idx_u32, 5125, len(indices), 'SCALAR', 34963)
    return {'attributes': attrs, 'indices': ia, 'material': material_idx, 'mode': 4}

def make_ellipsoid(center, radii, seg_u=40, seg_v=28):
    """UV 球参数化椭球，返回 positions/normals/uvs/indices。法线按椭球解析法线。"""
    cx, cy, cz = center; rx, ry, rz = radii
    positions, normals, uvs, indices = [], [], [], []
    for j in range(seg_v + 1):
        v = j / seg_v
        theta = v * math.pi
        st, ct = math.sin(theta), math.cos(theta)
        for i in range(seg_u + 1):
            u = i / seg_u
            phi = u * 2 * math.pi
            sp, cp = math.sin(phi), math.cos(phi)
            x, y, z = cx + rx * st * cp, cy + ry * ct, cz + rz * st * sp
            nx, ny, nz = (x - cx) / (rx * rx), (y - cy) / (ry * ry), (z - cz) / (rz * rz)
            L = math.sqrt(nx * nx + ny * ny + nz * nz) or 1
            positions.append((x, y, z))
            normals.append((nx / L, ny / L, nz / L))
            uvs.append((u, v))
    for j in range(seg_v):
        for i in range(seg_u):
            a = j * (seg_u + 1) + i
            b = a + seg_u + 1
            indices.extend([a, b, a + 1, b, b + 1, a + 1])
    return positions, normals, uvs, indices

def add_backhead(src, dst):
    gltf, bc = read_glb(src)
    # 独立纯色材质：深蓝黑 #182436, rough 0.65, metal 0.05, doubleSided
    color = [0x18 / 255, 0x24 / 255, 0x36 / 255, 1.0]
    mat_idx = len(gltf.get('materials', []))
    gltf.setdefault('materials', []).append({
        'name': 'BackHeadShell',
        'pbrMetallicRoughness': {'baseColorFactor': color, 'metallicFactor': 0.05, 'roughnessFactor': 0.65},
        'doubleSided': True,
    })
    # 椭球参数（与之前运行时椭球一致，内嵌进 GLB）
    center = (0.0, -0.02, -0.53)
    radii = (0.29, 0.30, 0.26)
    positions, normals, uvs, indices = make_ellipsoid(center, radii)
    mesh = gltf['meshes'][0]
    prim = append_primitive(gltf, bc, positions, normals, uvs, indices, mat_idx)
    mesh['primitives'].append(prim)
    gltf['buffers'][0]['byteLength'] = len(bc)
    write_glb(dst, gltf, bc)
    print(f'[backhead] {src} -> {dst}: +{len(positions)} verts, {len(indices)//3} tris, mat#{mat_idx}')

def make_female(src, dst):
    """从补好的 male 头生成女性版：顶点几何女性化（脸收窄、下巴略尖、头发拉长）。"""
    gltf, bc = read_glb(src)
    accs = gltf['accessors']; bvs = gltf['bufferViews']
    # 只变形第一个 primitive 的主头网格（POSITION accessor 0）
    pa = accs[0]; pbv = bvs[pa['bufferView']]
    base = pbv.get('byteOffset', 0) + pa.get('byteOffset', 0)
    step = pbv.get('byteStride', 12)
    n = pa['count']
    for i in range(n):
        x = struct.unpack_from('<f', bc, base + i * step + 0)[0]
        y = struct.unpack_from('<f', bc, base + i * step + 4)[0]
        z = struct.unpack_from('<f', bc, base + i * step + 8)[0]
        # 女性化（温和，仅脸颊/下颌，不碰头发与五官）：
        # 只收窄 z>-0.05 的脸部前区（头发在后 z<-0.05 不动），x 缩 0.93；
        # 下巴 y<0 再收到 0.90 并略上提，脸型更秀气。刘海/眉毛/眼睛保持原位不被遮挡。
        x2, y2, z2 = x, y, z
        if z > -0.05:
            sx = 0.93
            if y < 0.0:
                t = min(1.0, -y / 0.22)
                sx = 0.93 - 0.03 * t
            x2 = x * sx
            if y < 0.0:
                y2 = y + 0.010 * min(1.0, -y / 0.22)
        struct.pack_into('<f', bc, base + i * step + 0, x2)
        struct.pack_into('<f', bc, base + i * step + 4, y2)
        struct.pack_into('<f', bc, base + i * step + 8, z2)
    # 更新 accessor min/max
    xs = [struct.unpack_from('<f', bc, base + i * step + 0)[0] for i in range(0, n, 97)]
    ys2 = [struct.unpack_from('<f', bc, base + i * step + 4)[0] for i in range(0, n, 97)]
    zs = [struct.unpack_from('<f', bc, base + i * step + 8)[0] for i in range(0, n, 97)]
    pa['min'] = [min(xs), min(ys2), min(zs)]
    pa['max'] = [max(xs), max(ys2), max(zs)]
    # 女性头材质仅改名标识（贴图与色彩保持与原头一致，避免肤色失真）
    main_mat = gltf['meshes'][0]['primitives'][0].get('material', 0)
    gltf['materials'][main_mat]['name'] = 'FemaleHead'
    gltf['buffers'][0]['byteLength'] = len(bc)
    write_glb(dst, gltf, bc)
    print(f'[female] {src} -> {dst}: {n} verts deformed')

def shift_backhead(src, dst, d=(0.0, -0.2061, 0.0249)):
    """只平移 BackHeadShell primitive 的顶点（模型局部坐标），修正后脑勺盖住额头的问题。
    实测：椭球世界前壁顶到 z≈0.137（脸 z≈0.15），需沿世界 -z 后移 0.06；
    换算到模型局部坐标即 d=(0,-0.2061,0.0249)。主头顶点与其他 primitive 不动。"""
    gltf, bc = read_glb(src)
    accs = gltf['accessors']; bvs = gltf['bufferViews']; mats = gltf.get('materials', [])
    # 找到材质名为 BackHeadShell 的 primitive，取其 POSITION accessor
    target_acc = None
    for mesh in gltf['meshes']:
        for prim in mesh['primitives']:
            mi = prim.get('material')
            if mi is not None and mi < len(mats) and mats[mi].get('name') == 'BackHeadShell':
                target_acc = prim['attributes']['POSITION']
    if target_acc is None:
        raise SystemExit('BackHeadShell primitive not found in ' + src)
    pa = accs[target_acc]; pbv = bvs[pa['bufferView']]
    base = pbv.get('byteOffset', 0) + pa.get('byteOffset', 0)
    step = pbv.get('byteStride', 12)
    n = pa['count']
    for i in range(n):
        x = struct.unpack_from('<f', bc, base + i * step + 0)[0]
        y = struct.unpack_from('<f', bc, base + i * step + 4)[0]
        z = struct.unpack_from('<f', bc, base + i * step + 8)[0]
        struct.pack_into('<f', bc, base + i * step + 0, x + d[0])
        struct.pack_into('<f', bc, base + i * step + 4, y + d[1])
        struct.pack_into('<f', bc, base + i * step + 8, z + d[2])
    # 更新该 accessor 的 min/max
    xs = [struct.unpack_from('<f', bc, base + i * step + 0)[0] for i in range(n)]
    ys = [struct.unpack_from('<f', bc, base + i * step + 4)[0] for i in range(n)]
    zs = [struct.unpack_from('<f', bc, base + i * step + 8)[0] for i in range(n)]
    pa['min'] = [min(xs), min(ys), min(zs)]
    pa['max'] = [max(xs), max(ys), max(zs)]
    gltf['buffers'][0]['byteLength'] = len(bc)
    write_glb(dst, gltf, bc)
    print(f'[shiftback] {src} -> {dst}: {n} verts shifted by {d}')

def refine_backhead(src, dst):
    """参考用户要求：把 BackHeadShell 进一步收进头部并统一为原头发的深藏蓝烤漆质感。
    1) 几何：绕椭球中心把 z 半径缩到 0.86，再沿世界 -z 后移 0.025（换算局部位移如下），
       让前缘完全藏进刘海与额头皮肤，只填耳后与后脑。
    2) 材质：baseColorFactor 用从原头贴图头发区取样的 sRGB #223351 的线性值，
       roughness 0.38 / metalness 0.10（深藏蓝烤漆），与原立体头发质感一致，消除色差与哑光断层。
    只动 BackHeadShell 的 POSITION/NORMAL 与材质，主头与 body.glb 不动。"""
    gltf, bc = read_glb(src)
    accs = gltf['accessors']; bvs = gltf['bufferViews']; mats = gltf['materials']
    target = None; mat_idx = None
    for mesh in gltf['meshes']:
        for prim in mesh['primitives']:
            mi = prim.get('material')
            if mi is not None and mi < len(mats) and mats[mi].get('name') == 'BackHeadShell':
                target = prim; mat_idx = mi
    if target is None:
        raise SystemExit('BackHeadShell primitive not found in ' + src)

    # --- 材质：深藏蓝烤漆 ---
    hair_linear = [0.0160, 0.0331, 0.0823, 1.0]  # sRGB #223351 -> linear（原头贴图头发区取样）
    pbr = mats[mat_idx].setdefault('pbrMetallicRoughness', {})
    pbr.pop('baseColorTexture', None)
    pbr['baseColorFactor'] = hair_linear
    pbr['roughnessFactor'] = 0.38
    pbr['metallicFactor'] = 0.10
    mats[mat_idx]['doubleSided'] = True

    # --- 几何：绕中心缩 z + 世界后移 ---
    # 椭球局部中心（当前，已含上一轮 shiftback 的位移）
    pacc = accs[target['attributes']['POSITION']]
    pbv = bvs[pacc['bufferView']]
    pbase = pbv.get('byteOffset', 0) + pacc.get('byteOffset', 0)
    pstep = pbv.get('byteStride', 12)
    npos = pacc['count']
    cx = (pacc['min'][0] + pacc['max'][0]) / 2
    cy = (pacc['min'][1] + pacc['max'][1]) / 2
    cz = (pacc['min'][2] + pacc['max'][2]) / 2
    # 世界 -z 0.025 对应局部位移（按上一轮比例 0.06 -> (0,-0.2061,0.0249) 缩放）
    dz_local = (0.0, -0.2061 * (0.025/0.06), 0.0249 * (0.025/0.06))
    zscale = 0.86
    for i in range(npos):
        x = struct.unpack_from('<f', bc, pbase + i * pstep + 0)[0]
        y = struct.unpack_from('<f', bc, pbase + i * pstep + 4)[0]
        z = struct.unpack_from('<f', bc, pbase + i * pstep + 8)[0]
        nz = cz + (z - cz) * zscale + dz_local[2]
        struct.pack_into('<f', bc, pbase + i * pstep + 0, x + dz_local[0])
        struct.pack_into('<f', bc, pbase + i * pstep + 4, y + dz_local[1])
        struct.pack_into('<f', bc, pbase + i * pstep + 8, nz)

    # 更新 position accessor min/max
    xs = [struct.unpack_from('<f', bc, pbase + i * pstep + 0)[0] for i in range(npos)]
    ys = [struct.unpack_from('<f', bc, pbase + i * pstep + 4)[0] for i in range(npos)]
    zs = [struct.unpack_from('<f', bc, pbase + i * pstep + 8)[0] for i in range(npos)]
    pacc['min'] = [min(xs), min(ys), min(zs)]
    pacc['max'] = [max(xs), max(ys), max(zs)]

    # 法线：z 分量按 1/zscale 重新归一化（非均匀缩放的法线变换）
    if 'NORMAL' in target['attributes']:
        nacc = accs[target['attributes']['NORMAL']]; nbv = bvs[nacc['bufferView']]
        nbase = nbv.get('byteOffset', 0) + nacc.get('byteOffset', 0)
        nstep = nbv.get('byteStride', 12); nn = nacc['count']
        invz = 1.0 / zscale
        for i in range(nn):
            nx = struct.unpack_from('<f', bc, nbase + i * nstep + 0)[0]
            ny = struct.unpack_from('<f', bc, nbase + i * nstep + 4)[0]
            nz = struct.unpack_from('<f', bc, nbase + i * nstep + 8)[0] * invz
            L = (nx*nx + ny*ny + nz*nz) ** 0.5 or 1
            struct.pack_into('<f', bc, nbase + i * nstep + 0, nx / L)
            struct.pack_into('<f', bc, nbase + i * nstep + 4, ny / L)
            struct.pack_into('<f', bc, nbase + i * nstep + 8, nz / L)

    gltf['buffers'][0]['byteLength'] = len(bc)
    write_glb(dst, gltf, bc)
    print(f'[refine] {src} -> {dst}: BackHeadShell zscale={zscale}, dzLocal={dz_local}, mat={hair_linear} rough=0.38 metal=0.10')

def _accumulate_normals(positions, indices):
    """面片法线累加，朝外；返回逐顶点法线列表。"""
    nrm = [[0.0, 0.0, 0.0] for _ in positions]
    for t in range(0, len(indices), 3):
        ia, ib, ic = indices[t], indices[t+1], indices[t+2]
        pa, pb, pc = positions[ia], positions[ib], positions[ic]
        e1 = (pb[0]-pa[0], pb[1]-pa[1], pb[2]-pa[2])
        e2 = (pc[0]-pa[0], pc[1]-pa[1], pc[2]-pa[2])
        nx = e1[1]*e2[2]-e1[2]*e2[1]
        ny = e1[2]*e2[0]-e1[0]*e2[2]
        nz = e1[0]*e2[1]-e1[1]*e2[0]
        for k in (ia, ib, ic):
            nrm[k][0]+=nx; nrm[k][1]+=ny; nrm[k][2]+=nz
    normals=[]
    for n in nrm:
        L=math.sqrt(n[0]*n[0]+n[1]*n[1]+n[2]*n[2]) or 1
        normals.append((n[0]/L, n[1]/L, n[2]/L))
    return normals

def make_shell_geometry():
    """按常量生成一个水密卵形头骨：上部嵌入刘海、下部收窄成后颈。纯色无顶点色。
    极点各 1 顶点、中间环不重复接缝顶点，拓扑无边界边。返回 positions/normals/uvs/indices。"""
    cx, cy, cz = SHELL_POSITION
    rx, ry, rz = SHELL_SCALE
    def vert(ux, uy, uz, u, v):
        # 上半(local z<0)纵向压缩；下半(local z>0)X 收窄成后颈
        kz = SHELL_TOP_FLATTEN if uz < 0 else 1.0
        kt = (1.0 - SHELL_NECK_TAPER * uz) if uz > 0 else 1.0
        return (cx + ux * rx * kt, cy + uy * ry * kt, cz + uz * rz * kz, u, v)
    positions, uvs = [], []
    # 顶(uy=1) 一极，底(uy=-1) 一极，中间环不重复接缝
    p = vert(0, 1, 0, 0.5, 0.0); positions.append(p[:3]); uvs.append((p[3], p[4]))
    ring_start = []
    for j in range(1, SHELL_SEG_V):
        v = j / SHELL_SEG_V
        theta = v * math.pi
        st, ct = math.sin(theta), math.cos(theta)
        ring_start.append(len(positions))
        for i in range(SHELL_SEG_U):
            u = i / SHELL_SEG_U
            phi = u * 2 * math.pi
            sp, cp = math.sin(phi), math.cos(phi)
            p = vert(st * cp, ct, st * sp, u, v)
            positions.append(p[:3]); uvs.append((p[3], p[4]))
    bottom = len(positions)
    p = vert(0, -1, 0, 0.5, 1.0); positions.append(p[:3]); uvs.append((p[3], p[4]))
    indices = []
    U = SHELL_SEG_U
    r0 = ring_start[0]
    for i in range(U):
        a = r0 + i; b = r0 + (i + 1) % U
        indices.extend([0, b, a])
    for ri in range(len(ring_start) - 1):
        ra = ring_start[ri]; rb = ring_start[ri + 1]
        for i in range(U):
            a = ra + i; a2 = ra + (i + 1) % U
            b = rb + i; b2 = rb + (i + 1) % U
            indices.extend([a, a2, b, a2, b2, b])
    rl = ring_start[-1]
    for i in range(U):
        a = rl + i; b = rl + (i + 1) % U
        indices.extend([bottom, a, b])
    return positions, _accumulate_normals(positions, indices), uvs, indices

def make_strand_geometry(base, direction, length, rmax, upturn):
    """低多边形水滴/锥形立体发束：沿 direction 从 base 延伸，中段最粗、发尖收窄，末端沿 -z 微微上翘。
    水密：根部盖 + 侧面环带 + 尖端收束到单顶点。返回 positions/normals/uvs/indices。"""
    bx, by, bz = base
    dx, dy, dz = direction
    L = math.sqrt(dx*dx + dy*dy + dz*dz) or 1
    ax, ay, az = dx/L, dy/L, dz/L  # 单位轴（发流方向）
    # 构造与轴垂直的两个基向量 u,v
    ref = (0,0,1) if abs(az) < 0.9 else (0,1,0)
    ux, uy, uz = ay*ref[2]-az*ref[1], az*ref[0]-ax*ref[2], ax*ref[1]-ay*ref[0]
    ul = math.sqrt(ux*ux+uy*uy+uz*uz) or 1
    ux, uy, uz = ux/ul, uy/ul, uz/ul
    vx, vy, vz = ay*uz-az*uy, az*ux-ax*uz, ax*uy-ay*ux
    positions, uvs = [], []
    # 沿轴的环：t=0 根(半径0.12*rmax嵌入壳) -> t=0.4 最粗 -> t=1 尖(半径0)
    rings_t = [0.0, 0.15, 0.3, 0.4, 0.55, 0.7, 0.85, 0.95]
    for t in rings_t:
        # 半径剖面：水滴形（根细→中段鼓→尖细）
        if t < 0.4:
            rad = rmax * (0.12 + 0.88 * (t/0.4))
        else:
            rad = rmax * (1.0 - (t-0.4)/0.6) ** 0.7
        up = -upturn * (t*t)  # 发尖上翘(局部 -z)
        for i in range(STRAND_SEG):
            a = 2*math.pi*i/STRAND_SEG
            ca, sa = math.cos(a), math.sin(a)
            ox = (ux*ca + vx*sa) * rad
            oy = (uy*ca + vy*sa) * rad
            oz = (uz*ca + vz*sa) * rad
            positions.append((bx + ax*length*t + ox,
                              by + ay*length*t + oy,
                              bz + az*length*t + oz + up))
            uvs.append((i/STRAND_SEG, t))
    # 根盖中心 + 尖端
    root_c = len(positions)
    positions.append((bx, by, bz)); uvs.append((0.5, 0.0))
    tip = len(positions)
    positions.append((bx + ax*length, by + ay*length, bz + az*length - upturn)); uvs.append((0.5, 1.0))
    indices = []
    S = STRAND_SEG
    R = len(rings_t)
    # 根盖
    for i in range(S):
        indices.extend([root_c, (i+1)%S, i])
    # 环带
    for r in range(R-1):
        for i in range(S):
            a = r*S + i; a2 = r*S + (i+1)%S
            b = (r+1)*S + i; b2 = (r+1)*S + (i+1)%S
            indices.extend([a, a2, b, a2, b2, b])
    # 尖盖
    lr = (R-1)*S
    for i in range(S):
        indices.extend([tip, lr+i, lr+(i+1)%S])
    return positions, _accumulate_normals(positions, indices), uvs, indices

def rebuild_shell(src, dst):
    """从原始 new_head.glb 重建：纯色深蓝后脑壳 + 立体发束子网格（共用同一材质）。"""
    gltf, bc = read_glb(src)
    # 幂等：移除旧的 BackHeadShell / HairStrand primitive（按材质名定位）
    mats = gltf.get('materials', [])
    doomed = [mi for mi, m in enumerate(mats) if m.get('name') in ('BackHeadShell', 'HairStrand')]
    for mesh in gltf['meshes']:
        mesh['primitives'] = [p for p in mesh['primitives'] if p.get('material') not in doomed]
    # 统一材质：与正面刘海同款烤漆深蓝，无贴图/无顶点色
    mat_idx = len(mats)
    mats.append({
        'name': 'BackHeadShell',
        'pbrMetallicRoughness': {
            'baseColorFactor': list(SHELL_COLOR_LINEAR),
            'metallicFactor': SHELL_METALLIC,
            'roughnessFactor': SHELL_ROUGHNESS,
        },
        'doubleSided': SHELL_DOUBLE_SIDED,
    })
    # 后脑壳
    pos, nrm, uv, idx = make_shell_geometry()
    gltf['meshes'][0]['primitives'].append(append_primitive(gltf, bc, pos, nrm, uv, idx, mat_idx))
    vcount = len(pos)
    # 立体发束子网格（同材质，命名 HairStrand 便于识别，但共用 mat_idx 保证零色差）
    for si, (base, direction, length, rmax, upturn) in enumerate(STRANDS):
        sp, sn, su, si_idx = make_strand_geometry(base, direction, length, rmax, upturn)
        gltf['meshes'][0]['primitives'].append(append_primitive(gltf, bc, sp, sn, su, si_idx, mat_idx))
        vcount += len(sp)
    gltf['buffers'][0]['byteLength'] = len(bc)
    write_glb(dst, gltf, bc)
    print(f'[rebuild] {src} -> {dst}: shell pos={SHELL_POSITION} scale={SHELL_SCALE} '
          f'topFlatten={SHELL_TOP_FLATTEN} neckTaper={SHELL_NECK_TAPER} '
          f'color={SHELL_COLOR_LINEAR[:3]} rough{SHELL_ROUGHNESS}/metal{SHELL_METALLIC} '
          f'+{len(STRANDS)} strands, +{vcount} verts total')

if __name__ == '__main__':
    mode, src, dst = sys.argv[1], sys.argv[2], sys.argv[3]
    d = tuple(float(v) for v in sys.argv[4:7]) if len(sys.argv) >= 7 else None
    if mode == 'backhead': add_backhead(src, dst)
    elif mode == 'female': make_female(src, dst)
    elif mode == 'shiftback': shift_backhead(src, dst, d or (0.0, -0.2061, 0.0249))
    elif mode == 'refine': refine_backhead(src, dst)
    elif mode == 'rebuild': rebuild_shell(src, dst)
    else: raise SystemExit('unknown mode: ' + mode)
