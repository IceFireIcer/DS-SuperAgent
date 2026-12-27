"""Build the editable V4 films in Blender 5.3.

From app/artwork, with app dependencies installed:
blender -b --factory-startup --python-exit-code 1 -P build_wait_for_me.py
Append -- --clay to build the two blocking studies in render/wait-clay.blend.
"""

from math import asin, cos, pi, radians, sin, sqrt, tau
from pathlib import Path
import subprocess
import sys
import tempfile

import bpy
import numpy as np
from mathutils import Euler, Vector

ART = Path(__file__).resolve().parent
sys.path.insert(0, str(ART))
sys.dont_write_bytecode = True
from wait_ocean import ocean  # noqa: E402
import wait_motion as motion  # noqa: E402 - Blender does not add the script directory.

if not bpy.app.background or bpy.data.filepath:
    raise RuntimeError('Use a clean, background Blender process for this build.')
bpy.ops.wm.read_factory_settings(use_empty=True)


blocking = '--clay' in sys.argv


def key(owner, path, frame, value):
    setattr(owner, path, value)
    owner.keyframe_insert(data_path=path, frame=frame)


def track(owner, path, keys):
    for frame, value in keys:
        key(owner, path, frame, value)
    action = owner.id_data.animation_data.action
    channel = owner.path_from_id(path)
    for curve in action.layers[0].strips[0].channelbags[0].fcurves:
        if curve.data_path != channel:
            continue
        for i, point in enumerate(curve.keyframe_points):
            x, y = keys[i]
            slope = motion.slope(keys, i)
            left = (x - keys[i - 1][0]) / 3 if i else 1
            right = (keys[i + 1][0] - x) / 3 if i + 1 < len(keys) else 1
            point.interpolation = 'BEZIER'
            point.handle_left_type = point.handle_right_type = 'FREE'
            point.handle_left = (x - left, y - slope * left)
            point.handle_right = (x + right, y + slope * right)
        curve.update()


def node(tree, kind, x, y=0):
    n = tree.nodes.new(kind)
    n.location = (x, y)
    return n


def material(name, color):
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = (*color, 1)
    mat.node_tree.nodes.clear()
    return mat, mat.node_tree


def finish(tree, source, alpha=None):
    link = tree.links.new
    emission = node(tree, 'ShaderNodeEmission', 300)
    link(source, emission.inputs[0])
    output(tree, emission.outputs[0], alpha)


def output(tree, shader, alpha):
    link = tree.links.new
    if alpha is not None:
        mix = node(tree, 'ShaderNodeMixShader', 550)
        clear = node(tree, 'ShaderNodeBsdfTransparent', 300, 190)
        link(alpha, mix.inputs[0])
        link(clear.outputs[0], mix.inputs[1])
        link(shader, mix.inputs[2])
        shader = mix.outputs[0]
    link(shader, node(tree, 'ShaderNodeOutputMaterial', 800).inputs[0])


def satin(name, tint, roughness=0.31):
    mat, tree = material(name, tint)
    shader = node(tree, 'ShaderNodeBsdfPrincipled', -120)
    shader.inputs['Base Color'].default_value = (*tint, 1)
    shader.inputs['Roughness'].default_value = roughness
    shader.inputs['Anisotropic'].default_value = 0.68
    shader.inputs['Sheen Weight'].default_value = 0.13
    shader.inputs['Sheen Tint'].default_value = (0.22, 0.63, 1, 1)
    shader.inputs['Coat Weight'].default_value = 0.055
    shader.inputs['Emission Color'].default_value = (*tint, 1)
    shader.inputs['Emission Strength'].default_value = 0.23 if day else 0.16
    tangent = node(tree, 'ShaderNodeTangent', -340, -370)
    tangent.direction_type = 'RADIAL'
    tangent.axis = 'X'
    tree.links.new(tangent.outputs[0], shader.inputs['Tangent'])
    info = node(tree, 'ShaderNodeObjectInfo', -120, 200)
    output(tree, shader.outputs[0], info.outputs['Alpha'])
    return mat


def water(name, color):
    # Keep the water visible over either poster when exported to RGBA. The
    # broad refraction tint and the reflected key share a single alpha curve.
    tint = (0.016, 0.32, 0.69) if day and name.endswith('stroke') else color
    mat, tree = material(name, tint)
    link = tree.links.new
    glass = node(tree, 'ShaderNodeBsdfGlass', -300, 350)
    glass.inputs['Color'].default_value = (0.80, 0.94, 1, 1)
    glass.inputs['IOR'].default_value = 1.333
    glass.inputs['Roughness'].default_value = 0.065
    edge = node(tree, 'ShaderNodeLayerWeight', -740)
    edge.inputs['Blend'].default_value = 0.41
    rim = node(tree, 'ShaderNodeMixRGB', -520)
    link(edge.outputs['Facing'], rim.inputs[0])
    rim.inputs[1].default_value = (*tint, 1)
    rim.inputs[2].default_value = (1.15, 1.58, 1.82, 1)
    glow = node(tree, 'ShaderNodeEmission', -300)
    link(rim.outputs[0], glow.inputs[0])
    mix = node(tree, 'ShaderNodeMixShader', -50, 240)
    mix.inputs[0].default_value = 0.78
    link(glass.outputs[0], mix.inputs[1])
    link(glow.outputs[0], mix.inputs[2])
    fade = node(tree, 'ShaderNodeValue', 160, 450)
    fade.label = 'Dissolve'
    output(tree, mix.outputs[0], fade.outputs[0])
    return mat, fade.outputs[0]


def light_rig():
    scene.world = bpy.data.worlds.new(prefix + 'Water column')
    scene.world.color = (0.25, 0.36, 0.48) if day else (0.06, 0.11, 0.26)
    for name, pos, width, height, color, energy in [
        ('Softbox', (-4, -6, 8), 8, 3, (0.84, 0.94, 1), 1040 if day else 970),
        ('Skylight', (1, 3, 5), 10, 1.2, (0.37, 0.84, 1), 760 if day else 880),
        ('Bounce', (3, -5, -4), 7, 3, (0.62, 0.83, 1), 380 if day else 270),
    ]:
        lamp = bpy.data.lights.new(prefix + name, 'AREA')
        lamp.shape = 'RECTANGLE'
        lamp.size, lamp.size_y = width, height
        lamp.energy, lamp.color = energy, color
        obj = add(name, lamp)
        obj.location = pos
        obj.rotation_euler = (-Vector(pos)).to_track_quat('-Z', 'Y').to_euler()


def clay(name, tint):
    # A broad studio key and a cool rim, evaluated from the deformed normals.
    mat, tree = material(name, tint)
    link = tree.links.new
    normal = node(tree, 'ShaderNodeNewGeometry', -980)
    key_light = node(tree, 'ShaderNodeVectorMath', -760)
    key_light.operation = 'DOT_PRODUCT'
    key_light.inputs[1].default_value = (-0.45, -0.37, 0.81)
    link(normal.outputs['Normal'], key_light.inputs[0])
    intensity = node(tree, 'ShaderNodeMapRange', -570)
    intensity.inputs['From Min'].default_value = -1
    link(key_light.outputs['Value'], intensity.inputs[0])
    ramp = node(tree, 'ShaderNodeValToRGB', -350)
    ramp.color_ramp.interpolation = 'B_SPLINE'
    stops = ramp.color_ramp.elements
    stops.new(0.32)
    stops.new(0.68)
    for stop, amount, bias in zip(
        stops, [0.29, 0.23, 0.82, 1.13], [(0.65, 0.80, 1), (0.70, 0.88, 1), (0.95, 0.99, 1), (1, 1, 1)]
    ):
        stop.color = (*(a * amount * b for a, b in zip(tint, bias)), 1)
    link(intensity.outputs[0], ramp.inputs[0])
    edge = node(tree, 'ShaderNodeLayerWeight', -300, -300)
    edge.inputs[0].default_value = 0.21
    mix = node(tree, 'ShaderNodeMixRGB', 40)
    mix.blend_type = 'SCREEN'
    mix.inputs[2].default_value = (0.30, 0.45, 0.55, 1) if max(tint) > 0.1 else (0.02, 0.03, 0.05, 1)
    link(edge.outputs['Facing'], mix.inputs[0])
    link(ramp.outputs[0], mix.inputs[1])
    info = node(tree, 'ShaderNodeObjectInfo', 0, 230)
    finish(tree, mix.outputs[0], info.outputs['Alpha'])
    return mat


def flat(name, color):
    mat, tree = material(name, color)
    rgb = node(tree, 'ShaderNodeRGB', -200)
    rgb.outputs[0].default_value = (*color, 1)
    alpha = node(tree, 'ShaderNodeValue', -200, 180)
    alpha.label = 'Dissolve'
    finish(tree, rgb.outputs[0], alpha.outputs[0])
    return mat, alpha.outputs[0]


def image_plane(name, image, size, center, mask=False):
    mat, tree = material(name, (0.1, 0.22, 0.31))
    tex = node(tree, 'ShaderNodeTexImage', -700)
    tex.image = image
    color = tex.outputs[0]
    alpha = None
    if mask:
        # Reuse the actual mask, including the counter and the cut-out eyes.
        if blocking:
            tone = node(tree, 'ShaderNodeValToRGB', -350)
            tone.color_ramp.elements[0].color = (0.20, 0.29, 0.37, 1)
            tone.color_ramp.elements[1].color = (0.95, 0.99, 1, 1)
            tone.color_ramp.elements.new(0.24).color = (0.56, 0.67, 0.74, 1)
            tree.links.new(color, tone.inputs[0])
            color = tone.outputs[0]
        blend = node(tree, 'ShaderNodeMath', 20, 250)
        blend.operation = 'MULTIPLY'
        tree.links.new(tex.outputs[1], blend.inputs[0])
        track(blend.inputs[1], 'default_value', timing_keys([(160, 0), (165, 1)]))
        alpha = blend.outputs[0]
    finish(tree, color, alpha)
    w, h = (d / 2 for d in size)
    plane = mesh(name, [(-w, 0, -h), (w, 0, -h), (w, 0, h), (-w, 0, h)], [(0, 1, 2, 3)], [mat])
    plane.data.uv_layers.new().data.foreach_set('uv', [0, 0, 1, 0, 1, 1, 0, 1])
    plane.location = center
    return plane


def sea_plate():
    # One deterministic low-contrast depth plate for judging motion in both shots.
    w, h = 960, 540
    y, x = np.mgrid[0:h, 0:w].astype('f')
    x /= w
    y /= h
    u = x - 0.43 * y
    beam = np.zeros_like(u)
    for phase, width, weight in [
        (-0.22, 0.040, 0.28),
        (-0.17, 0.02, 0.11),
        (-0.108, 0.062, 0.30),
        (0.012, 0.033, 0.18),
        (0.06, 0.012, 0.06),
        (0.13, 0.07, 0.17),
        (0.30, 0.12, 0.09),
    ]:
        beam += weight * np.exp(-(((u - phase) / width) ** 2))
    sunlight = np.exp(-(((x - 0.26) / 0.53) ** 2) - ((1 - y) / 0.30) ** 2)
    light = 0.16 * y + 0.30 * (y**3) + 0.26 * sunlight + beam * (y**1.7)
    light *= 1 - 0.35 * ((x - 0.48) ** 2 + (y - 0.52) ** 2)
    rgba = np.ones((h, w, 4), dtype='f')
    rgba[:, :, :3] = [0.013, 0.041, 0.071] + light[:, :, None] * [0.15, 0.30, 0.36]
    rng = np.random.default_rng(417)
    for _ in range(58):
        a, b = rng.integers(16, (w - 16, h - 16))
        region = np.s_[b - 14 : b + 14, a - 14 : a + 14]
        radius = rng.uniform(0.6, 2.1)
        d = ((x[region] * w - a) ** 2 + (y[region] * h - b) ** 2) / radius**2
        rgba[region][:, :, :3] += (rng.uniform(0.01, 0.07) * np.exp(-d))[:, :, None]
    img = bpy.data.images.new('Slate • blocking plate', w, h, float_buffer=True)
    img.pixels.foreach_set(rgba.ravel())
    img.pack()
    return img


def svg():
    with tempfile.TemporaryDirectory() as temp:
        path = Path(temp) / 'mark.png'
        subprocess.run(
            ['node', '-e', "require('sharp')('../logo/whale.svg').png().toFile(process.argv[1])", str(path)],
            check=True,
            cwd=ART.parent,
        )
        img = bpy.data.images.load(str(path))
        img.pack()
        img.filepath = '//mark.png'
        return img


def add(name, data=None, parent=None):
    obj = bpy.data.objects.new(prefix + name, data)
    scene.collection.objects.link(obj)
    obj.parent = parent
    return obj


def mesh(name, vertices, faces, materials, parent=None):
    data = bpy.data.meshes.new(prefix + name)
    data.from_pydata(vertices, [], faces)
    for mat in materials:
        data.materials.append(mat)
    for poly in data.polygons:
        poly.use_smooth = True
    data.update()
    return add(name, data, parent)


def skin(name, rows, materials, groups, targets=None, bands=None):
    # Closed polar loft, two end poles and shared rings. The same cage is used
    # for the swim and for the return stroke curling into the negative space.
    count = len(rows[1])
    vertices = [p for row in rows for p in row]
    faces, colors = [], []
    for i in range(len(rows) - 1):
        start = 1 + (i - 1) * count
        for j in range(count):
            a, b = start + j, start + (j + 1) % count
            if i == 0:
                face = (0, b + count, a + count)
            elif i == len(rows) - 2:
                face = (a, b, len(vertices) - 1)
            else:
                face = (a, b, b + count, a + count)
            faces.append(face)
            if bands:
                colors.append(bands(i, j))
    obj = mesh(name, vertices, faces, materials, root)
    for poly, index in zip(obj.data.polygons, colors):
        poly.material_index = index
    obj.shape_key_add(name='Swim')
    for label, grid in (targets or {}).items():
        shape = obj.shape_key_add(name=label)
        for point, co in zip(shape.data, (p for row in grid for p in row)):
            point.co = co
    vertex_groups = {}
    for idx, co in enumerate(vertices):
        for bone, weight in groups(co):
            if bone not in vertex_groups:
                vertex_groups[bone] = obj.vertex_groups.new(name=bone)
            vertex_groups[bone].add([idx], weight, 'REPLACE')
    obj.modifiers.new('Spline skin', 'ARMATURE').object = rig
    subdiv = obj.modifiers.new('Porcelain', 'SUBSURF')
    subdiv.levels = 1
    subdiv.render_levels = 2
    whale.append(obj)
    return obj


def vertebra(i):
    return f'Spine.{i+1:02}'


def weights(co):
    joint = min(11, max(-1, (co[0] + 0.48) * 12 / 1.22 - 0.5))
    a = int(joint // 1)
    yield 'Head' if a < 0 else vertebra(a), 1 - (joint - a)
    if joint > a:
        yield vertebra(a + 1), joint - a


def tube(sections, sides, point):
    return [
        [point(i, j * tau / sides) for j in range(1 if i in (0, sections - 1) else sides)]
        for i in range(sections)
    ]


# X, centre Z, height radius, depth radius. A full forehead runs into the
# narrow peduncle. The folded cross-sections follow the two strokes of whale.svg.
BODY = [
    (-0.99, -0.04, 0, 0),
    (-0.985, -0.04, 0.099, 0.106),
    (-0.94, -0.027, 0.234, 0.241),
    (-0.84, -0.008, 0.351, 0.352),
    (-0.71, 0.01, 0.423, 0.406),
    (-0.55, 0.023, 0.475, 0.45),
    (-0.36, 0.033, 0.466, 0.436),
    (-0.18, 0.038, 0.418, 0.39),
    (0.01, 0.024, 0.34, 0.321),
    (0.17, 0.0, 0.255, 0.253),
    (0.30, -0.025, 0.189, 0.198),
    (0.42, -0.043, 0.135, 0.143),
    (0.53, -0.044, 0.103, 0.106),
    (0.63, -0.031, 0.084, 0.089),
    (0.72, 0.0, 0.079, 0.077),
    (0.77, 0.018, 0.048, 0.045),
    (0.80, 0.03, 0, 0),
]
FOLD = [
    (-0.925, -0.12, 0, 0),
    (-0.915, -0.115, 0.11, 0.08),
    (-0.87, -0.11, 0.21, 0.13),
    (-0.785, -0.11, 0.302, 0.17),
    (-0.66, -0.108, 0.376, 0.19),
    (-0.51, -0.11, 0.412, 0.21),
    (-0.35, -0.11, 0.401, 0.21),
    (-0.18, -0.13, 0.338, 0.20),
    (0.00, -0.18, 0.27, 0.16),
    (0.21, -0.29, 0.211, 0.14),
    (0.47, -0.348, 0.16, 0.12),
    (0.69, -0.282, 0.135, 0.10),
    (0.82, -0.113, 0.112, 0.10),
    (0.773, 0.084, 0.107, 0.086),
    (0.625, 0.140, 0.096, 0.07),
    (0.503, 0.149, 0.062, 0.043),
    (0.44, 0.14, 0, 0),
]


def body():
    def shape(table, i, angle, roll=0):
        x, z, h, d = table[i]
        before, after = table[max(i - 1, 0)], table[min(i + 1, len(table) - 1)]
        turn = motion.ease(7, 11, i) if table is FOLD else 0
        dx = (1 - turn) * 0.25 + turn * (after[0] - before[0])
        dz = turn * (after[1] - before[1])
        length = sqrt(dx * dx + dz * dz)
        # Fix each colour seam to a ring index so the subdivision carries the
        # belly into a point instead of stepping from face to face.
        u = min(angle, tau - angle) * 48 / tau
        jaw = asin(-0.22 - 0.778 * motion.ease(4, 11, i))
        back = asin(0.84 - 0.67 * motion.ease(3, 14, i))
        if u <= 8:
            a = -pi / 2 + (jaw + pi / 2) * u / 8
        elif u <= 18:
            a = jaw + (back - jaw) * (u - 8) / 10
        else:
            a = back + (pi / 2 - back) * (u - 18) / 6
        if angle > pi:
            a = pi - a
        a += roll * sin(i * pi / 16)
        height = h * sin(a)
        offset = -0.11 * turn if table is FOLD else 0
        return (x - height * dz / length, d * cos(a) + offset, z + height * dx / length)

    def band(i, j):
        if j < 8 or j >= 40:
            return 2
        return int(18 <= j < 30)

    skin(
        'Whale • mantle',
        tube(17, 48, lambda i, a: shape(BODY, i, a)),
        [ash, mist, ivory],
        weights,
        {
            'Bank': tube(17, 48, lambda i, a: shape(BODY, i, a, 0.33)),
            'Fold': tube(17, 48, lambda i, a: shape(FOLD, i, a)),
        },
        band,
    )

    def underpass(i, a, folded=False):
        t = i / 16
        if not folded:
            return (-0.40 + 0.23 * t, 0.08 + 0.016 * cos(a), 0.02 + 0.016 * sin(a))
        x = -0.43 + 1.04 * t
        z = -0.285 + 0.438 * motion.ease(0.08, 0.99, t)
        radius = (0.221 - 0.16 * t) * sin(pi * t) ** 0.39
        return x, 0.12 - 0.136 * t + 0.69 * radius * cos(a), z + radius * sin(a)

    skin(
        'Whale • return fold',
        tube(17, 24, underpass),
        [ash],
        weights,
        {'Fold': tube(17, 24, lambda i, a: underpass(i, a, True))},
    )


def flippers(side, suffix):
    def section(i, a, tucked=False):
        t = i / 12
        width = 0.15 * sqrt(max(0, sin(t * pi))) * (1.15 - 0.45 * t)
        x = -0.29 + 0.407 * t**1.45
        y = side * (0.293 + 0.284 * t)
        z = -0.071 - 0.425 * t + 0.080 * t**3
        p = Vector(
            (
                x + width * cos(a),
                y - 0.49 * width * sin(a),
                z + 0.84 * width * cos(a) * t - 0.43 * side * width * sin(a),
            )
        )
        if tucked:
            return Vector((-0.4, 0, -0.13)) + 0.10 * p
        return p

    skin(
        'Fin.' + suffix,
        tube(13, 24, section),
        [fin],
        lambda co: [('Fin.' + suffix, 1)],
        {'Fold': tube(13, 24, lambda i, a: section(i, a, True))},
    )

    def lobe(i, a, spread=0, folded=False):
        t = i / 16
        chord = sqrt(max(0, sin(t * pi))) * (0.22 - 0.085 * t)
        if folded:
            x = 0.538 - side * (0.394 * t - 0.028 * sin(t * pi) - 0.71 * chord * cos(a))
            return (x, -0.132 + side * 0.38 * chord * sin(a), 0.177 + 0.333 * t + 0.56 * chord * cos(a))
        x = 0.649 + 0.35 * t - 0.042 * sin(t * pi) + chord * cos(a)
        return (
            x,
            side * (0.002 + (0.385 + spread * 0.048) * t),
            0.01 + 0.105 * t**3 - 0.025 * sin(t * pi) - side * chord * 0.425 * sin(a),
        )

    skin(
        'Fluke.' + suffix,
        tube(17, 24, lobe),
        [mist, fin],
        lambda co: [('Fluke.' + suffix, 1)],
        {
            'Fan': tube(17, 24, lambda i, a: lobe(i, a, 1)),
            'Fold': tube(17, 24, lambda i, a: lobe(i, a, folded=True)),
        },
        lambda i, j: int(cos((j + 0.5) * tau / 24) < -0.10),
    )


def eyes(side, suffix):
    for glint in (False, True):

        def lens(i, a, blink=0, folded=False, glance=0):
            t = (i / 12 - 0.5) * pi
            height = (0.014 if glint else 0.084) * (1 - 0.93 * blink)
            width = 0.013 if glint else 0.049
            if folded:
                center = Vector((-0.66 - 0.102 * side, -0.218, -0.021))
                out = Vector((0, -1, 0))
            else:
                center = Vector(
                    (-0.757 + 0.062 * glance, side * (0.368 + 0.032 * glance), 0.055 - 0.017 * glance)
                )
                out = Vector((-0.52, 0.854 * side, 0))
            across = Vector((out.y, -out.x, 0))
            if glint:
                center += out * 0.027 + across * 0.007 + Vector((0, 0, 0.032 * (1 - blink)))
            return (
                center
                + across * (width * cos(t) * cos(a))
                + out * (width * 0.68 * cos(t) * sin(a))
                + Vector((0, 0, height * sin(t)))
            )

        name = 'Glint.' if glint else 'Eye.'
        skin(
            name + suffix,
            tube(13, 24, lens),
            [shine if glint else ink],
            lambda co: [('Head', 1)],
            {
                'Blink': tube(13, 24, lambda i, a: lens(i, a, 1)),
                'Glance': tube(13, 24, lambda i, a: lens(i, a, glance=1)),
                'Fold': tube(13, 24, lambda i, a: lens(i, a, 0, True)),
            },
        )


def controls():
    armature = add('Whale • controls', bpy.data.armatures.new(prefix + 'Swimmer'), root)
    spine = bpy.data.curves.new(prefix + 'Wave', 'CURVE')
    spine.dimensions = '3D'
    spine.resolution_u = 12
    guide = add('Spine guide', spine, root)
    guide.hide_render = True
    curve = spine.splines.new('BEZIER')
    curve.bezier_points.add(8)
    for i, pt in enumerate(curve.bezier_points):
        pt.co = (-0.48 + 1.22 * i / 8, 0, 0)
        pt.handle_left_type = pt.handle_right_type = 'AUTO'
    bpy.context.view_layer.objects.active = armature
    bpy.ops.object.mode_set(mode='EDIT')
    bones = armature.data.edit_bones

    def bone(name, start, end, parent=None):
        b = bones.new(name)
        b.head, b.tail = start, end
        b.align_roll(Vector((0, 0, 1)))
        if parent:
            b.parent = parent
        return b

    last = None
    for i in range(12):
        last = bone(vertebra(i), (-0.48 + i * 1.22 / 12, 0, 0), (-0.48 + (i + 1) * 1.22 / 12, 0, 0), last)
        last.use_connect = i > 0
    bone('Head', (-0.48, 0, 0), (-0.93, 0, 0), bones[vertebra(0)])
    for sign, suffix in [(-1, 'L'), (1, 'R')]:
        bone('Fin.' + suffix, (-0.275, sign * 0.31, -0.083), (0.23, sign * 0.48, -0.34), bones[vertebra(2)])
        bone('Fluke.' + suffix, (0.72, 0, 0), (1.05, sign * 0.42, 0.08), last)
    bpy.ops.object.mode_set(mode='OBJECT')
    armature.show_in_front = True
    armature.data.display_type = 'BBONE'
    for b in armature.data.bones:
        b.bbone_x = b.bbone_z = 0.02
    follow = armature.pose.bones[vertebra(11)].constraints.new('SPLINE_IK')
    follow.target = guide
    follow.chain_count = 12
    follow.use_curve_radius = False
    follow.use_even_divisions = True
    follow.y_scale_mode = 'FIT_CURVE'
    follow.xz_scale_mode = 'NONE'
    return armature, curve.bezier_points


def pearl():
    orb_mat = clay('Pearl • warm core', (2.7, 1.87, 0.93) if blocking else (2.7, 1.51, 0.68))
    bpy.ops.mesh.primitive_uv_sphere_add(segments=32, ring_count=16, radius=0.066)
    orb = bpy.context.object
    orb.name = prefix + 'Pearl'
    orb.data.materials.append(orb_mat)
    for poly in orb.data.polygons:
        poly.use_smooth = True
    mat, tree = material('Pearl • aura', (1, 0.67, 0.30))
    link = tree.links.new
    coords = node(tree, 'ShaderNodeTexCoord', -920)
    dist = node(tree, 'ShaderNodeVectorMath', -730)
    dist.operation = 'DISTANCE'
    dist.inputs[1].default_value = (0.5, 0.5, 0.5)
    link(coords.outputs['Generated'], dist.inputs[0])
    ramp = node(tree, 'ShaderNodeValToRGB', -500)
    stops = ramp.color_ramp.elements
    stops[0].color = (1, 1, 1, 1)
    stops[1].color = (0, 0, 0, 1)
    stops[1].position = 0.5
    for t, v in [(0.05, 0.76), (0.09, 0.36), (0.15, 0.14), (0.25, 0.052), (0.36, 0.015)]:
        stops.new(t).color = (v, v, v, 1)
    link(dist.outputs['Value'], ramp.inputs[0])
    color = node(tree, 'ShaderNodeRGB', -240)
    aura = (1.55, 0.912, 0.358) if blocking else (1.55, 0.66 if day else 0.75, 0.175)
    color.outputs[0].default_value = (*aura, 1)
    finish(tree, color.outputs[0], ramp.outputs[0])
    mesh(
        'Pearl • falloff',
        [(-0.57, 0.012, -0.57), (0.57, 0.012, -0.57), (0.57, 0.012, 0.57), (-0.57, 0.012, 0.57)],
        [(0, 1, 2, 3)],
        [mat],
        orb,
    )
    return orb


def performance():
    for frame in range(1, end - 14):
        yield frame, motion.sample(motion.DAILY_CUT, frame) if daily else frame


def timing_keys(keys):
    if daily:
        return [(frame, motion.sample(keys, f)) for frame, f in performance()]
    return keys


def animate(route, guide, orb):
    bones = rig.pose.bones
    for frame, f in performance():
        distance = motion.sample(route.timing, f)
        center = route.at(distance)
        fold, flap, fins, blink = motion.pose(f)
        orientation = motion.heading(f - 3)
        key(root, 'rotation_euler', frame, orientation)
        for point, co in zip(guide, motion.spine(f, orientation, fold)):
            key(point, 'co', frame, co)
        glance = motion.ease(43, 49, f) - motion.ease(53, 61, f)
        for obj in whale:
            values = obj.data.shape_keys.key_blocks
            for name, val in [
                ('Fold', fold),
                ('Blink', blink),
                ('Glance', glance),
                ('Bank', abs(orientation.x) * 1.7 * (1 - fold)),
                ('Fan', (0.55 + min(0.45, abs(flap))) * (1 - fold)),
            ]:
                if name in values:
                    key(values[name], 'value', frame, val)
        head = motion.heading(f)
        neck = bones['Head']
        neck.rotation_mode = 'XYZ'
        base = motion.heading(f - 1)
        key(neck, 'rotation_euler', frame, (head.y - base.y, 0, head.z - base.z))
        for sign, side in [(-1, 'L'), (1, 'R')]:
            fin = bones['Fin.' + side]
            fin.rotation_mode = 'XYZ'
            key(fin, 'rotation_euler', frame, (0.8 * fins, sign * 0.17 * (1 - fold), -sign * fins * 0.56))
            fluke = bones['Fluke.' + side]
            flare = radians(56)
            turn = Euler(
                (
                    (flare + 0.33 * flap) * (1 - fold),
                    (-0.36 - 0.75 * flap) * (1 - fold),
                    sign * 0.06 * (1 - fold),
                )
            )
            rest = fluke.bone.matrix_local.to_quaternion()
            delta = rest.inverted() @ turn.to_quaternion() @ rest
            key(fluke, 'rotation_quaternion', frame, delta)
        key(orb, 'location', frame, motion.pearl(f, center))
        scale = 1 + 0.048 * sin(0.54 * f)
        scale *= 1 - motion.ease(160, 165, f)
        key(orb, 'scale', frame, (max(scale, 0.001),) * 3)
    key(orb, 'hide_render', end - 16, False)
    key(orb, 'hide_render', end - 15, True)
    for obj in whale:
        key(obj, 'color', end - (17 if daily else 18), (1, 1, 1, 1))
        key(obj, 'color', end - 15, (1, 1, 1, 0))
        key(obj, 'hide_render', end - 16, False)
        key(obj, 'hide_render', end - 15, True)
        key(obj, 'hide_viewport', end - 17, False)
        key(obj, 'hide_viewport', end - 16, True)


def path_curve(route):
    path = bpy.data.curves.new(prefix + 'Centreline', 'CURVE')
    path.dimensions = '3D'
    path.resolution_u = 100
    path.use_path = True
    spline = path.splines.new('BEZIER')
    spline.bezier_points.add(len(route.segments))
    pts = spline.bezier_points
    pts[0].co = route.start
    pts[0].handle_left = route.start
    for i, (outgoing, incoming, co) in enumerate(route.segments):
        pts[i].handle_right = outgoing
        pts[i + 1].co = co
        pts[i + 1].handle_left = incoming
    pts[-1].handle_right = pts[-1].co
    obj = add('Travel • arc length', path)
    obj.hide_render = True
    obj.hide_set(True)
    return obj


def wake(name, points, radius, color, fade, timing, offset=0):
    mat, opacity = (flat if blocking else water)(prefix + name, color)
    track(opacity, 'default_value', fade)
    data = bpy.data.curves.new(prefix + name, 'CURVE')
    data.dimensions = '3D'
    data.twist_mode = 'MINIMUM'
    data.materials.append(mat)
    curve = data.splines.new('POLY')
    curve.points.add(len(points) - 1)
    for i, (p, co) in enumerate(zip(curve.points, points)):
        t = i / (len(points) - 1)
        direction = points[min(i + 1, len(points) - 1)] - points[max(0, i - 1)]
        normal = Vector((-direction.z, 0, direction.x)).normalized()
        shift = offset * sin(t * 8 * pi + 0.5) + 0.024 * sin(11 * pi * t)
        p.co = (*(co + normal * shift), 1)
        p.radius = (0.75 + 0.25 * cos(t * 11 * pi)) * motion.ease(0, 0.035, t) * (1 - motion.ease(0.96, 1, t))
        p.tilt = 0.60 * sin(9 * pi * t) + 0.3 * cos(21 * pi * t)
    obj = add(name, data)
    tree = bpy.data.node_groups.new(prefix + name, 'GeometryNodeTree')
    tree.interface.new_socket(name='Water', in_out='INPUT', socket_type='NodeSocketGeometry')
    tree.interface.new_socket(name='Film', in_out='OUTPUT', socket_type='NodeSocketGeometry')
    link = tree.links.new
    trim = node(tree, 'GeometryNodeTrimCurve', -550)
    trim.mode = 'FACTOR'
    link(node(tree, 'NodeGroupInput', -780).outputs[0], trim.inputs['Curve'])
    track(trim.inputs['End'], 'default_value', timing)
    circle = node(tree, 'GeometryNodeCurvePrimitiveCircle', -550, -280)
    circle.inputs['Radius'].default_value = radius
    circle.inputs['Resolution'].default_value = 8
    thin = node(tree, 'GeometryNodeTransform', -300, -280)
    thin.inputs['Scale'].default_value = (1, 0.28, 1)
    link(circle.outputs[0], thin.inputs[0])
    ribbon = node(tree, 'GeometryNodeCurveToMesh', -60)
    link(trim.outputs['Curve'], ribbon.inputs['Curve'])
    link(thin.outputs[0], ribbon.inputs['Profile Curve'])
    parameter = node(tree, 'GeometryNodeSplineParameter', -810, 400)
    taper = node(tree, 'ShaderNodeValToRGB', -590, 400)
    stops = taper.color_ramp.elements
    stops[1].color = (0, 0, 0, 1)
    stops.new(0.06).color = (1, 1, 1, 1)
    stops.new(0.94).color = (1, 1, 1, 1)
    link(parameter.outputs['Factor'], taper.inputs[0])
    link(taper.outputs[0], ribbon.inputs['Scale'])
    assign = node(tree, 'GeometryNodeSetMaterial', 170)
    assign.inputs['Material'].default_value = mat
    link(ribbon.outputs[0], assign.inputs[0])
    link(assign.outputs[0], node(tree, 'NodeGroupOutput', 390).inputs[0])
    obj.modifiers.new('Water • measured distance', 'NODES').node_group = tree


def currents(route):
    length = route.stops[8]
    points = [route.at(length * i / 640) for i in range(641)]
    timing = [(f, max(0.0001, min(1, (d - 0.47) / length))) for f, d in timing_keys(route.timing)]
    fade = [(1, 0.08), (29, 0.22), (87, 0.18), (110, 0.25), (140, 0.37), (147, 0.32), (165, 0)]
    fade = timing_keys(fade)
    wake('Return stroke', points, 0.071, (0.43, 0.71, 0.82), fade, timing)
    wake('Thread', points, 0.017, (0.73, 0.91, 1), fade, timing, 0.093)


def build():
    global rig, root, whale
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = 12 if blocking else 48
    scene.cycles.use_denoising = not blocking
    scene.cycles.denoising_input_passes = 'RGB_ALBEDO_NORMAL'
    scene.cycles.use_adaptive_sampling = False
    scene.cycles.max_bounces = 0 if blocking else 2
    scene.cycles.diffuse_bounces = 0
    scene.cycles.glossy_bounces = 1
    scene.cycles.sample_clamp_indirect = 1.5
    scene.cycles.transparent_max_bounces = 16
    scene.cycles.seed = 417
    scene.render.use_persistent_data = True
    scene.render.dither_intensity = 0
    scene.view_settings.view_transform = 'Standard'
    scene.render.resolution_x, scene.render.resolution_y = 1920, 1080
    scene.render.resolution_percentage = 100
    scene.render.fps = 30
    if daily:
        scene.render.use_motion_blur = True
        scene.render.motion_blur_shutter = 0.14
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGB'
    scene.render.image_settings.compression = 12
    scene.render.filepath = '//render/wait/' + prefix.strip().lower() + '/'
    scene.frame_start, scene.frame_end = 1, end
    markers = (
        [
            (1, 'Together'),
            (10, 'Look back'),
            (15, 'Turn'),
            (22, 'Wait'),
            (26, 'Catch up'),
            (39, 'Infinity'),
            (41, 'Fold'),
            (45, 'Settle'),
        ]
        if daily
        else [
            (1, 'Together'),
            (36, 'Brake'),
            (46, 'Look back'),
            (54, 'Turn'),
            (90, 'Wait'),
            (108, 'Catch up'),
            (138, 'Infinity'),
            (145, 'Fold'),
            (165, 'Settle'),
        ]
    )
    for f, name in markers:
        scene.timeline_markers.new(name, frame=f)
    camera = add('Fixed • 16 by 9', bpy.data.cameras.new(prefix + 'Orthographic'))
    camera.data.type = 'ORTHO'
    camera.data.ortho_scale = 16
    camera.location = (0, -20, 0)
    camera.rotation_euler.x = pi / 2
    scene.camera = camera
    plate = image_plane('Sea', sea, (16, 9), (0, 3, 0))
    if not blocking:
        plate.visible_shadow = False
        plate.visible_diffuse = False
        plate.visible_glossy = False
        light_rig()
    signature = image_plane('Signature • whale.svg', mark, (1.92, 1.134), (0, -1.7, 1.35), True)
    key(signature, 'hide_viewport', end - 17, True)
    key(signature, 'hide_viewport', end - 16, False)
    route = motion.Route()
    whale = []
    root = add('Travel')
    travel = root.constraints.new('FOLLOW_PATH')
    travel.name = 'Pace • distance along the swim'
    travel.target = path_curve(route)
    travel.use_fixed_location = True
    travel.use_curve_follow = False
    track(travel, 'offset_factor', [(f, d / route.stops[-1]) for f, d in timing_keys(route.timing)])
    root.empty_display_size = 0.12
    rig, guide = controls()
    body()
    for side, suffix in [(-1, 'L'), (1, 'R')]:
        flippers(side, suffix)
        eyes(side, suffix)
    animate(route, guide, pearl())
    currents(route)
    scene.frame_set(1)
    bpy.ops.object.select_all(action='DESELECT')
    bpy.context.view_layer.objects.active = rig


intro = bpy.context.scene
mark = svg()
ink = clay('Ink', (0.007, 0.017, 0.027) if blocking else (0.003, 0.009, 0.025))
shine = clay('Catchlight', (1.3, 1.4, 1.5))
for day in [False] if blocking else [False, True]:
    if blocking:
        sea = sea_plate()
        ash = clay('Dove grey', (0.29, 0.395, 0.496))
        mist = clay('Mist • dorsal ribbon', (0.59, 0.701, 0.783))
        ivory = clay('Porcelain • chin', (0.96, 0.98, 1))
        fin = clay('Slate • fins', (0.25, 0.33, 0.4))
    else:
        sea = ocean(day)
        ash = satin('Cobalt', (0.008, 0.055, 0.50) if day else (0.014, 0.112, 0.67))
        mist = satin('Sky • dorsal ribbon', (0.025, 0.46, 0.94) if day else (0.047, 0.52, 0.99), 0.26)
        ivory = satin('Pearl white • chin', (0.80, 0.93, 0.99), 0.44)
        fin = satin('Indigo • fins', (0.01, 0.099, 0.54) if day else (0.015, 0.167, 0.71))
    for daily in (False, True):
        shot, end = ('Daily', 60) if daily else ('Intro', 180)
        name = shot + ('-light' if day else '')
        prefix = name + ' '
        scene = intro if not daily and not day else bpy.data.scenes.new(name)
        scene.name = name
        bpy.context.window.scene = scene
        build()
if blocking:
    (ART / 'render').mkdir(exist_ok=True)
bpy.context.window.scene = intro
for area in bpy.context.screen.areas:
    if area.type == 'VIEW_3D':
        view = area.spaces.active
        view.region_3d.view_perspective = 'CAMERA'
        view.overlay.show_overlays = False
        view.shading.type = 'MATERIAL'
        view.shading.use_scene_lights = True
bpy.context.preferences.filepaths.save_version = 0
bpy.ops.wm.save_as_mainfile(
    filepath=str(ART / ('render/wait-clay.blend' if blocking else 'wait-for-me.blend')), compress=True
)
