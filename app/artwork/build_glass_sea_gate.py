"""Blender 5.3: blender -b --factory-startup --python-exit-code 1 -P build_glass_sea_gate.py

Run in a fresh background process. Node with the app's sharp rasterizes the
original SVG once. Texture, geometry and both lighting setups are then packed.
"""
from math import cos, sin, pi, tau, radians
from pathlib import Path
import random
import subprocess
import sys
import tempfile

import bpy
import numpy as np

ART = Path(__file__).resolve().parent
SEED = 83146
rng = random.Random(SEED)
if not bpy.app.background or bpy.data.filepath:
    raise RuntimeError('Build in a fresh background Blender process with --factory-startup')
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.name = 'DS SuperAgent Glass Sea Gate'
scene['Theme'] = 0
scene.id_properties_ui('Theme').update(min=0, max=1, description='0 Midnight Abyss / 1 Morning Lagoon')
scene.render.engine = 'CYCLES'
scene.render.fps = 30
scene.frame_start, scene.frame_end = 1, 180
scene.render.resolution_x, scene.render.resolution_y = 1920, 1080
scene.render.resolution_percentage = 100
scene.render.film_transparent = True
scene.render.image_settings.file_format = 'PNG'
scene.render.image_settings.color_mode = 'RGBA'
scene.render.image_settings.compression = 12
scene.render.filepath = '//render/frame_'
scene.render.use_persistent_data = True
scene.cycles.seed = SEED
scene.cycles.samples = 256
scene.cycles.use_adaptive_sampling = True
scene.cycles.adaptive_threshold = .055
scene.cycles.adaptive_min_samples = 4
scene.cycles.use_denoising = True
scene.cycles.denoiser = 'OPENIMAGEDENOISE'
scene.cycles.max_bounces = 5
scene.cycles.transmission_bounces = 4
scene.cycles.transparent_max_bounces = 8
scene.cycles.sample_clamp_indirect = 4
scene.view_settings.view_transform = 'Standard'
scene.render.dither_intensity = 0
sets = {}
for name in 'GATE OCEAN WHALE CURRENTS DROPLETS SHARDS LIGHTS CAMERA COMPOSITE'.split():
    sets[name] = bpy.data.collections.new(name)
    scene.collection.children.link(sets[name])
for frame, name in [(1, 'Against gravity'), (19, 'Contact'), (52, 'Beyond'), (78, 'Hold'),
                    (82, 'Breach'), (103, 'Weightless'), (139, 'The ocean within'), (166, 'Signature')]:
    scene.timeline_markers.new(name, frame=frame)


def theme(owner, prop, night=0, morning=1, index=-1):
    driver = owner.driver_add(prop, index).driver
    var = driver.variables.new()
    var.name = 'day'
    var.targets[0].id_type = 'SCENE'
    var.targets[0].id = scene
    var.targets[0].data_path = '["Theme"]'
    driver.expression = f'{night} + day * ({morning} - {night})'


def keys(owner, path, *values):
    for frame, value in values:
        if path == 'scale' and isinstance(value, (int, float)):
            value = (value,) * 3
        setattr(owner, path, value)
        owner.keyframe_insert(data_path=path, frame=frame)


def make(group, name, data=None, mat=None, parent=None):
    obj = bpy.data.objects.new(name, data)
    sets[group].objects.link(obj)
    obj.parent = parent
    if mat:
        data.materials.append(mat)
    return obj


def mesh(name, points, faces):
    data = bpy.data.meshes.new(name)
    data.from_pydata(points, [], faces)
    data.polygons.foreach_set('use_smooth', np.ones(len(faces), dtype=bool))
    data.update()
    return data


def nodes_for(mat):
    mat.use_nodes = True
    tree = mat.node_tree
    tree.nodes.clear()
    return tree.nodes.new, tree.links.new


def glass(name, color, refraction, roughness, radiance=0, metallic=.08):
    mat = bpy.data.materials.new(name)
    node, link = nodes_for(mat)
    bsdf = node('ShaderNodeBsdfPrincipled')
    bsdf.inputs['Base Color'].default_value = (*color, 1)
    bsdf.inputs['Metallic'].default_value = metallic
    bsdf.inputs['IOR'].default_value = 1.38
    bsdf.inputs['Coat Weight'].default_value = .4
    bsdf.inputs['Transmission Weight'].default_value = refraction
    theme(bsdf.inputs['Roughness'], 'default_value', roughness, roughness * 1.55)
    bsdf.inputs['Emission Color'].default_value = (*color, 1)
    theme(bsdf.inputs['Emission Strength'], 'default_value', radiance, radiance * .33)
    output = node('ShaderNodeOutputMaterial')
    output.location.x = 360
    link(bsdf.outputs[0], output.inputs['Surface'])
    return mat


def thread(group, name, points, radius, mat, parent=None, taper=True):
    data = bpy.data.curves.new(name, 'CURVE')
    data.dimensions = '3D'
    data.bevel_depth = radius
    data.bevel_resolution = 3
    spline = data.splines.new('POLY')
    spline.points.add(len(points) - 1)
    for i, (point, xyz) in enumerate(zip(spline.points, points)):
        point.co = (*xyz, 1)
        if taper:
            point.radius = .02 + sin(pi * i / (len(points) - 1)) ** .65
    return make(group, name, data, mat, parent)


def packed_image(name, pixels):
    height, width, _ = pixels.shape
    image = bpy.data.images.new(name, width, height, alpha=True, float_buffer=False)
    image.colorspace_settings.name = 'sRGB'
    image.pixels.foreach_set(np.ascontiguousarray(pixels, dtype=np.float32).ravel())
    image.pack()
    return image


def smooth(field, radius):
    for axis in (0, 1):
        pad = [(0, 0), (0, 0)]
        pad[axis] = (radius+1, radius)
        integral = np.cumsum(np.pad(field, pad), axis=axis, dtype='d')
        field = (np.take(integral, range(2*radius+1, integral.shape[axis]), axis=axis)
                 - np.take(integral, range(field.shape[axis]), axis=axis)) / (2*radius+1)
    return field


def reference_textures():
    # Reuse the packed environment maps on rebuild. For the initial build,
    # pass the three artist's 4K references (wave, deep, bright) after --.
    names = ['Tail wave', 'Deep surface', 'Bright surface', 'Sand']
    if '--' not in sys.argv:
        with bpy.data.libraries.load(str(ART/'glass-sea-gate.blend')) as (_, data):
            data.images = names.copy()
        if not all(data.images):
            raise ValueError('Expected packed water maps or three reference paths after --')
        return data.images
    wave, deep, bright = sys.argv[sys.argv.index('--')+1:]
    maps = []
    for name, path, rect in zip(names, (wave, deep, bright, wave),
                                [(2370,900,305,236), (0,0,2090,470), (0,0,3800,243), (0,1680,3840,480)]):
        with tempfile.TemporaryDirectory() as folder:
            texture = Path(folder) / (name+'.png')
            subprocess.run(['node', '-e', """
                const [left, top, width, height] = process.argv.slice(3).map(Number)
                require('sharp')(process.argv[1]).extract({left, top, width, height})
                    .resize({width: Math.min(width, 1920)}).png().toFile(process.argv[2])
            """, path, str(texture), *map(str, rect)], cwd=ART.parent, check=True)
            image = bpy.data.images.load(str(texture))
            image.name = name
            image.pack()
            image.filepath = '//'+texture.name
            maps.append(image)
    return maps


wave_map, deep_map, bright_map, sand_map = reference_textures()
for texture in (wave_map, deep_map, bright_map, sand_map):
    texture.use_fake_user = True


def sample(texture, u, v):
    w, h = texture.size
    pixels = np.empty(h*w*4, dtype='f')
    texture.pixels.foreach_get(pixels)
    return pixels.reshape(h,w,4)[(v.clip(0,1)*(h-1)).astype(int), (u.clip(0,1)*(w-1)).astype(int), :3]


def fade(x):
    x = np.clip(x, 0, 1)
    return x*x*(3-2*x)


def water_light(day):
    # Integrate slanting shafts through a rippled water ceiling and project
    # two intersecting wave fields onto a perspective seabed.
    y, x = np.mgrid[-1:1:1080j, -16/9:16/9:1920j].astype('f')
    depth = 2.24 - y
    beam = ((-x if day else x) + 1.42) / depth - .49
    veil = np.zeros_like(x)
    for frequency, phase in [(8, .2), (13, 2.3), (27, 1.9), (47, 4), (83, .7), (158, 2.5)]:
        veil += (np.sin(beam * frequency + phase) + 1) / frequency ** .55
    shafts = smooth(veil ** 2, 3) * np.exp(-abs(beam) * 1.35 - (1-y) * 1.44)
    shafts *= .91 + .09*np.sin(5*x + 8*y + 1.8*np.cos(7*y))
    distance = np.maximum(.08, -.06 - y)
    u = x * 5 / distance
    v = 14 / distance
    warp = np.cos(1.75 * u + .4 * v) + np.sin(1.35 * v)
    wave = np.sin(u + np.cos(v + warp)) + np.sin(v + .64 * np.sin(u + warp))
    caustic = np.exp(-np.abs(wave) * 12) + .4 * np.exp(-np.abs(wave) * 2)
    caustic *= np.maximum(0, distance - .15) * np.exp(-x*x - 14*(y+.66)**2)
    haze = np.exp(-1.6*x*x - 2*(y-.16)**2)
    top = sample(bright_map if day else deep_map, .5+x*9/32, 1 - (1-y)*(3.2 if day else 1.9))
    floor = sample(sand_map, .5+x*9/32, (1+y)*2.1)
    surface = fade((y - (.69 if day else .49)) / (.24 if day else .41))[...,None]
    if day:
        color = [.08,.71,.87] + (.55*haze + .26*x + .34)[...,None]*[.39,.13,.095]
        color += shafts[...,None]*[.39,.16,.09]
        color += (.14*caustic)[...,None]
        color += (floor - color) * fade((-y-.42)/.53)[...,None]
    else:
        color = [.005,.032,.073] + (haze*.68 + .34*(y+1))[...,None]*[.004,.127,.204]
        color += shafts[...,None]*[.16,.406,.51] + caustic[...,None]*[.02,.062,.073]
    color += (top - color) * surface
    return packed_image('Lagoon' if day else 'Abyss', np.dstack([color.clip(0,1), np.ones_like(x)]))


camera = make('CAMERA', '01 • Underwater dolly', bpy.data.cameras.new('Glass port'))
scene.camera = camera
camera.data.type = 'ORTHO'
widths = [(1, 8.45), (19, 7.9), (44, 12.2), (77, 10.4), (81, 10.4), (91, 8.35),
          (97, 6.8), (106, 9.25), (121, 9.65), (138, 10.35), (154, 13.5), (166, 25), (180, 25)]
keys(camera.data, 'ortho_scale', *widths)
for frame, degrees in [(1, -5), (44, 0), (77, 3), (81, 3), (94, -5), (103, -13),
                       (121, 0), (138, 12), (154, 2), (165, 0)]:
    angle = radians(degrees)
    keys(camera, 'location', (frame, (25*sin(angle), 0, 25*cos(angle))))
    keys(camera, 'rotation_euler', (frame, (0, angle, 0)))

# A camera-locked light field keeps distant detail steady through the dolly.
plate = bpy.data.materials.new('Ocean • projected shafts')
node, link = nodes_for(plate)
coords = node('ShaderNodeTexCoord')
coords.location = (-640, 0)
mix = node('ShaderNodeMixRGB')
theme(mix.inputs[0], 'default_value')
for i in range(2):
    tex = node('ShaderNodeTexImage')
    tex.location = (-340, 100 - 340*i)
    tex.image = water_light(i)
    tex.extension = 'EXTEND'
    link(coords.outputs['Window'], tex.inputs[0])
    link(tex.outputs['Color'], mix.inputs[i+1])
emission = node('ShaderNodeEmission')
emission.location.x = 240
link(mix.outputs[0], emission.inputs[0])
out = node('ShaderNodeOutputMaterial')
out.location.x = 460
link(emission.outputs[0], out.inputs['Surface'])
back = make('OCEAN', 'Sunlit water and seabed', mesh('Light field',
    [(-25,-15,-37), (25,-15,-37), (25,15,-37), (-25,15,-37)], [(0,1,2,3)]), plate, camera)
back.visible_shadow = False
scene.world = bpy.data.worlds.new('Deep water')
for i, pair in enumerate([(.006,.58), (.05,.84), (.12,1)]):
    theme(scene.world, 'color', *pair, index=i)

# Use the SVG itself so the mask, negative space and three colour gradients
# always track the mark embedded in the Electron page.
with tempfile.TemporaryDirectory() as folder:
    texture_path = Path(folder) / 'whale.png'
    subprocess.run(['node', '-e', "require('sharp')('../logo/whale.svg').png().toFile(process.argv[1])",
                    str(texture_path)], cwd=ART.parent, check=True)
    mark = bpy.data.images.load(str(texture_path))
    mark.pack()
    mark.filepath = '//whale.png'
    rgba = np.empty(1600 * 945 * 4, dtype='f')
    mark.pixels.foreach_get(rgba)
    rgba = rgba.reshape(945, 1600, 4)
    alpha = rgba[:, :, 3]


def crystal():
    # Bake a sun-facing double bevel in UV space. This follows the two eye
    # sockets and the tail aperture even as the mesh flexes.
    y, x = np.mgrid[0:945,0:1600].astype('f')
    inner = smooth(smooth(alpha, 6), 4)
    thick = smooth(smooth(alpha, 24), 20)
    wide = smooth(smooth(alpha, 60), 42)
    dy, dx = np.gradient(thick)
    facing = (.34*dx - dy) / np.maximum(.0001, np.hypot(dx,dy))
    azure = fade((rgba[:,:,1]-.255)*4) * (1-fade(rgba[:,:,0]*3))
    color = rgba[:,:,:3] * [.42,.87,1.04] + azure[...,None]*[0,.163,.035]
    white = fade((rgba[:,:,0]-.36)*3)
    color += ([.8,.893,.97] - color)*white[...,None]
    color *= (.68 + .33*wide + .09*np.sin(.004*x+.007*y))[...,None]
    depth = np.maximum(.0,1-wide)
    color += (depth * (.65 + .36*facing))[...,None]*[.14,.35,.44]
    glint = np.exp(-((inner-.63)/.131)**2) + .44*np.exp(-((thick-.716)/.049)**2)
    glint *= (.46+.31*facing**2+.23*facing) * (.78+.22*np.sin(.021*x+.016*y))
    color += glint[...,None]*[.94,1,1]
    color += (np.maximum(0,facing)**3 * np.maximum(0,1-thick))[...,None]*[.48,.62,.6]
    wells = (x<390) & (y>355) & (y<554) & (x>96)
    color *= (1-.63*wells*(1-fade((thick-.57)/.3)))[...,None]
    return packed_image('Crown glass • polished lip', np.dstack([color.clip(0,1), np.ones_like(x)]))


def whale_mesh():
    # Inflate the actual silhouette into a smooth relief with a rounded lip at
    # each aperture. UVs stay on the original paths even as the tail flexes.
    y, x = np.mgrid[0:945:237j, 0:1600:401j]
    mask = alpha[np.minimum(944, y.astype(int)), np.minimum(1599, x.astype(int))]
    rounded = smooth(smooth(mask, 14), 14)
    volume = smooth(smooth(mask, 36), 30)
    z = .23 * rounded + .54 * volume + .085 * smooth(mask, 3)
    z += .09 * smooth((rgba[np.minimum(944, y.astype(int)), np.minimum(1599, x.astype(int)),1] > .26)*mask, 6)
    z += .13 * np.exp(-((x-800)/225)**2 - ((y-367)/135)**2)
    coords = np.stack([(x-800)*.00375, (y-472.5)*.00375, z], axis=-1).reshape(-1, 3)
    rows, cols = mask.shape
    corners = np.flatnonzero((smooth(mask, 2)[:-1,:-1] > 0).ravel())
    starts = corners + corners // (cols-1)
    faces = np.column_stack((starts, starts+1, starts+cols+1, starts+cols))
    data = mesh('SVG • inflated silhouette', coords.tolist(), faces.tolist())
    uv = np.stack((x/1600, y/945), axis=-1).reshape(-1, 2)
    data.uv_layers.new(name='Original 1600 × 945').data.foreach_set(
        'uv', np.ascontiguousarray(uv[faces], dtype='f').ravel())
    return data


body_mat = bpy.data.materials.new('Cobalt • opal • moving caustics')
node, link = nodes_for(body_mat)
tex = node('ShaderNodeTexImage')
tex.image = mark
tex.location = (-800, 150)
polish = node('ShaderNodeTexImage')
polish.location = (-790, 480)
polish.image = crystal()
body = node('ShaderNodeBsdfPrincipled')
body.inputs['Coat Weight'].default_value = .45
body.inputs['Coat Roughness'].default_value = .11
body.inputs['Metallic'].default_value = .27
body.inputs['Transmission Weight'].default_value = .38
theme(body.inputs['Roughness'], 'default_value', .127, .16)
link(polish.outputs['Color'], body.inputs['Base Color'])
keys(body.inputs['Emission Strength'], 'default_value', (60, .01), (81, .09), (92, .89), (111, .8))
coords = node('ShaderNodeTexCoord')
coords.location = (-1100, -260)
noise = node('ShaderNodeTexNoise')
noise.location = (-890, -260)
noise.noise_dimensions = '4D'
noise.inputs['Scale'].default_value = 4.7
noise.inputs['Detail'].default_value = 1.5
keys(noise.inputs['W'], 'default_value', (56, 0), (145, .86), (164, 1.5))
link(coords.outputs['UV'], noise.inputs['Vector'])
caustic = node('ShaderNodeValToRGB')
caustic.location = (-520, -490)
ramp = caustic.color_ramp
ramp.interpolation = 'EASE'
ramp.elements[0].position = .454
ramp.elements[1].position = .486
ramp.elements[0].color = ramp.elements[1].color = (0,0,0,1)
ramp.elements.new(.469).color = (.015,.084,.156,1)
link(noise.outputs['Fac'], caustic.inputs['Fac'])
sheen = node('ShaderNodeMixRGB')
sheen.blend_type = 'ADD'
sheen.location = (-230, 50)
link(polish.outputs['Color'], sheen.inputs[1])
link(caustic.outputs[0], sheen.inputs[2])
link(sheen.outputs[0], body.inputs['Emission Color'])
bump = node('ShaderNodeBump')
bump.location = (-490,-240)
bump.inputs['Strength'].default_value = .27
bump.inputs['Distance'].default_value = .13
link(noise.outputs['Fac'], bump.inputs['Height'])
link(bump.outputs[0], body.inputs['Coat Normal'])
flat = node('ShaderNodeEmission')
flat.location = (140, 230)
link(tex.outputs['Color'], flat.inputs['Color'])
blend = node('ShaderNodeMixShader')
blend.location = (400, 0)
link(body.outputs[0], blend.inputs[1])
link(flat.outputs[0], blend.inputs[2])
keys(blend.inputs[0], 'default_value', (152, 0), (165, 1))
cutout = node('ShaderNodeMixShader')
cutout.location = (640, 0)
clear = node('ShaderNodeBsdfTransparent')
clear.location = (400, 260)
link(tex.outputs['Alpha'], cutout.inputs[0])
link(clear.outputs[0], cutout.inputs[1])
link(blend.outputs[0], cutout.inputs[2])
output = node('ShaderNodeOutputMaterial')
output.location = (890, 0)
link(cutout.outputs[0], output.inputs['Surface'])
whale = make('WHALE', 'Infinity • original SVG', whale_mesh(), body_mat)
whale.shape_key_add(name='Inflated')
fold = whale.shape_key_add(name='Tail kick')
flat_key = whale.shape_key_add(name='Match SVG')
for i, point in enumerate(fold.data):
    x, y, z = point.co
    amount = max(0, (x-.5)/2.5) ** 2
    point.co.z += .75 * amount
    point.co.y += .39 * amount
    flat_key.data[i].co.z = 0
keys(fold, 'value', (56, 0), (77, .72), (81, .72), (89, 0), (100, 1), (119, .1),
     (138, .46), (157, 0), (166, .38), (170, 0))
keys(flat_key, 'value', (142, 0), (165, 1))
keys(whale, 'scale', (1, 0), (51, 0), (64, .49), (77, .6), (81, .6), (91, 1.04),
     (97, 2.06), (108, .97), (121, .985), (138, 1.01), (154, .88), (166, .5), (180, .5))
keys(whale, 'location', (51, (1.4,0,-2)), (72, (.24,.23,-1.3)), (77, (.1,.23,-1.2)),
     (81, (.1,.23,-1.2)), (91, (-.3,.26,.4)), (97, (1.4,.46,1.65)), (108, (-.16,.34,.72)),
     (121, (0,.3,.55)), (138, (0,.22,.45)), (154, (0,.92,.2)), (166, (0,2.109375,.2)))
keys(whale, 'rotation_euler', (56, (0,-.4,.03)), (81, (0,-.18,0)), (92, (.15,.15,-.22)),
     (100, (.11,.28,-.13)), (121, (.07,.14,.06)), (138, (.04,.03,.14)), (154, (0,0,0)))

sea = glass('Optical water', (.55,.84,.98), .97, .045, .012)
rim = glass('Film • iridescent rim', (.24,.67,.92), .9, .047, .08)
foam = glass('Pearl', (.39,.91,1), .32, .18, 1.1)
streams = [glass('Main', (.014,.16,.94), .14,.14,1.8),
           glass('Router', (.018,.75,.94), .23,.09,1.45), foam]


def sphere(name, segments=20, rows=13, drop=False):
    points, faces = [], []
    for j in range(rows + 1):
        latitude = pi * (j/rows - .5)
        y = sin(latitude)
        radius = cos(latitude) * (1 + .29*y if drop else 1)
        for i in range(segments):
            a = tau * i / segments
            points.append((cos(a)*radius, y * (1.35 if drop else 1), sin(a)*radius))
            if j:
                k = j * segments + i
                n = j * segments + (i+1) % segments
                faces.append((k-segments, k, n, n-segments))
    return mesh(name, points, faces)


first = make('OCEAN', 'The rising drop', sphere('Inverted drop', 64, 40, True), sea)
keys(first, 'location', (1, (0,-1.58,.45)), (16, (0,-.31,.45)), (27, (0,.22,.2)))
keys(first, 'scale', (1, .105), (12, .41), (23, .29), (29, 0))
echo = make('WHALE', 'First reflection', whale.data, parent=first)
echo.scale = (.198,.198,.198)
echo.location.z = -.59
for i in range(3):
    ripple = thread('OCEAN', 'Capillary wave', [(cos(a), .095*sin(a), .05*sin(a))
                    for a in np.linspace(0,tau,128)], .012, rim)
    ripple.location = (0,-1.72,.03)
    keys(ripple, 'scale', (1, .3*i), (15+i*2, .88+.65*i), (29+i*3, 2.45+.5*i))
    keys(ripple.data, 'bevel_depth', (1,.006), (12,.01), (29+i*3,0))

# Negative space at x=963..1328, y=430..713 in the 1600 × 945 mark.
gate = make('GATE', 'Sea gate • to the tail aperture')
keys(gate, 'location', (1, (0,.22,0)), (81, (0,.22,0)), (94, (.42,.22,-.34)),
     (121, (.88,.24,-.26)), (138, (1.10,.09,-.2)), (154, (1.14,.59,.04)), (166, (.65,1.92,0)))
keys(gate, 'scale', (1, .001), (21, .001), (43, 1), (77, .94), (81,.94), (95, 1.12),
     (107,.88), (136,.63), (154,.243), (162,.122), (166,0))
keys(gate, 'rotation_euler', (20,(.13,.66,0)), (51, (.08,.16,0)), (81,(.05,0,0)),
     (103, (.04,-.55,-.14)), (136, (.18,-.7,.2)), (153,(0,0,0)))

# The receding gate reveals the break of a wave through the tail, then the
# opening clears for the precisely matched vector mark.
window = bpy.data.materials.new('Surf • through the gate')
node, link = nodes_for(window)
coord = node('ShaderNodeTexCoord')
shift = node('ShaderNodeVectorMath')
shift.operation = 'ADD'
link(coord.outputs['Generated'], shift.inputs[0])
keys(shift.inputs[1], 'default_value', (139,(-.2,0,0)),(163,(.03,0,0)))
crest = node('ShaderNodeTexImage')
crest.image = wave_map
crest.extension = 'EXTEND'
link(shift.outputs[0], crest.inputs[0])
water = node('ShaderNodeEmission')
link(crest.outputs[0], water.inputs[0])
theme(water.inputs[1], 'default_value', .62, 1.06)
reveal = node('ShaderNodeMixShader')
link(node('ShaderNodeBsdfTransparent').outputs[0], reveal.inputs[1])
link(water.outputs[0], reveal.inputs[2])
keys(reveal.inputs[0],'default_value',(141,0),(149,1),(156,1),(165,0))
link(reveal.outputs[0], node('ShaderNodeOutputMaterial').inputs[0])
aperture = [(.31,-.39),(.96,-1.02),(2.11,-1.02),(2.11,.1),(1.42,.31),(.94,.14)]
surf = make('GATE','Wave behind the aperture',mesh('Surf',[(x,y,-.05) for x,y in aperture],
            [tuple(range(len(aperture)))]),window,whale)
keys(surf,'hide_render',(140,True),(141,False),(164,False),(165,True))


def water_arc(a, radius, phase):
    r = radius + .056*sin(3*a+phase) + .03*cos(7*a-phase) + .008*sin(19*a)
    return (r*cos(a), r*sin(a), .21*sin(2*a+phase) + .053*sin(5*a))


# Wavy meniscus with a thickness gradient. A shape key curls it into the
# asymmetric, left-pointing outline seen inside the tail.
for j in range(7):
    start = j * 1.87
    span = [tau, 3.9, 2.4, 1.9, 1.6, 1.1, .85][j]
    arc = [water_arc(a, 2.19 + .051*j, .61*j) for a in np.linspace(start, start+span, 241)]
    band = thread('GATE', 'Meniscus %02d' % j, arc, [.052,.052,.036,.022,.013,.009,.007][j],
                  [rim, sea, rim, sea, streams[1], foam, streams[1]][j], gate, j != 0)
    for i, p in enumerate(band.data.splines[0].points):
        p.radius *= 1.05 + .5*sin(i*.047+j) + .26*cos(i*.149)
    band.shape_key_add(name='Circular')
    tip = band.shape_key_add(name='Inner tail contour')
    for p in tip.data:
        x, y, z = p.co
        p.co.y = .8 * y * (1 + .22*x)
    keys(tip, 'value', (139,0), (154,1))
    keys(band.data,'bevel_factor_start', (86,0), (114,.72), (136,.84), (152,0))
    width = band.data.bevel_depth
    keys(band.data,'bevel_depth',(88,width),(109,width*.24),(139,width*.18),(153,width*.7))
    keys(band, 'rotation_euler', (17,(0,0,-.77*j)), (77,(0,0,-.3*j)), (81,(0,0,-.3*j)), (151,(0,0,0)))

points, faces = [], []
for j in range(36):
    radius = j / 35
    for i in range(160):
        a = tau*i/160
        x,y,z = water_arc(a,2.19,0)
        points.append((x*radius, y*radius, z*radius**3 + .011*sin(radius*25+3*a)*radius))
        k = j*160+i
        n = j*160+(i+1)%160
        if j:
            faces.append((k-160,k,n,n-160))
film = make('GATE','Elastic membrane',mesh('Rippled membrane',points,faces),sea,gate)
film.shape_key_add(name='At rest')
pressure = film.shape_key_add(name='Pressure')
burst = film.shape_key_add(name='Open')
for i, p in enumerate(pressure.data):
    r = (i//160)/35
    p.co.z += .93 * (1-r*r)
    if r > 0:
        burst.data[i].co *= (.93 + .07*r) / r
    else:
        burst.data[i].co = tuple(.93 * v for v in water_arc(i*tau/160,2.19,0))
    burst.data[i].co.z += (1-r) * (.5 + .58*sin(5*i*tau/160))
keys(pressure, 'value', (53,0), (77,.65), (81,.65), (87,1), (97,0))
keys(burst, 'value', (81,0), (94,1))
keys(film, 'scale', (98,1), (109,0))

# Three corrugated sheets form the trailing edge of the breach. Their rims
# pull into the orbit at different speeds as the membrane snaps back.
spray = sea.copy()
spray.name = 'Mist • thinning sheets'
node = spray.node_tree.nodes.new
link = spray.node_tree.links.new
thinning = node('ShaderNodeMixShader')
link(node('ShaderNodeBsdfTransparent').outputs[0], thinning.inputs[1])
link(spray.node_tree.nodes.get('Principled BSDF').outputs[0], thinning.inputs[2])
link(thinning.outputs[0], spray.node_tree.nodes.get('Material Output').inputs[0])
keys(thinning.inputs[0],'default_value',(87,.55),(94,.62),(106,.24),(123,0))
for layer in range(3):
    points, faces = [], []
    for column in range(121):
        u = column/120
        angle = -1.48 + 3.02*u + .22*layer
        for row in range(9):
            v = row/8
            tip = (sin(53*u+layer)+sin(27*u+layer*2)+.39*cos(79*u))*.14
            radius = 1.74 + v*(.7+tip) * sin(pi*u)**.36
            points.append((radius*cos(angle)+.54*v, radius*sin(angle)*.83,
                           .15*sin(28*u+v*2+layer)+v*v*tip + .18*layer))
            k = column*9+row
            if row and column:
                faces.append((k-10,k-1,k,k-9))
    sheet = make('GATE','Silk of water %d'%layer,mesh('Splash',points,faces),spray)
    keys(sheet,'location',(83,(.04,.2,-.18)),(95,(.84,.19,-.34)),(117,(1.5,.2,-.28)),(134,(1.42,0,0)))
    keys(sheet,'scale',(82+layer,0),(91+layer,.86),(101,(1.28,.95,.81)),(116,(.55,.64,.42)),(132,0))
    keys(sheet,'rotation_euler',(86,(.12,.11*layer,-.24)),(121,(.3,.4,.2+layer*.51)))
    keys(sheet,'hide_render',(81,True),(82,False),(122,False),(123,True))
for j in range(2):
    eye = make('WHALE','Two lights',sphere('Glimmer'),foam,whale)
    eye.location = (([166,336][j]-800)*.00375, -.08, .84)
    keys(eye, 'scale', (58,0), (71,(.071,.137,.05)), (81,(.071,.137,.05)), (87,0))
for j in range(11):
    angle = rng.uniform(0,tau)
    crack = thread('GATE','Hairline',[(r*cos(angle+rng.uniform(-.03,.03)),
                   r*sin(angle+rng.uniform(-.03,.03)),.35) for r in np.linspace(2.17, rng.uniform(1.24,1.91),10)],
                   .009,foam,gate)
    keys(crack.data,'bevel_factor_end',(65+j,0),(81,1))
    keys(crack,'scale',(83,1),(92,0))


def infinity(a, size=1):
    return (3.35*size*sin(a), .26+1.24*size*sin(2*a) - .23*sin(a), .22-1.42*cos(a))


for i, mat in enumerate(streams):
    path = []
    for a in np.linspace(-pi/2, pi/2, 150):
        side = (-1,1,.43)[i]
        path.append((2.23*side*cos(a),2.23*sin(a),.41+.1*cos(a*4)))
    run = thread('CURRENTS',['Main','Router','Worker'][i]+' • wake',path,.018,mat,gate)
    keys(run.data, 'bevel_factor_end', (23+i*2,0), (48+i,1))
    keys(run.data, 'bevel_factor_start',(43,0),(66,1))
    for j in range(2):
        start = i*2.1 + j*.12
        path = [infinity(a,1+.046*i+.026*j) for a in np.linspace(start,start+3.85,190)]
        wake = thread('CURRENTS',['Main','Router','Worker'][i]+' • orbit',path,.012,mat)
        wake.rotation_euler.z = .12*i - .09*j
        keys(wake.data, 'bevel_factor_end', (90+i*2,0),(119+i*3,1))
        keys(wake.data, 'bevel_factor_start', (121,0),(151+i,1))
        keys(wake.data, 'bevel_depth', (90,.002),(117,.005-.003*j),(144,0))

bead = sphere('One shared droplet')
bead.materials.append(sea)
for i in range(180):
    a = rng.uniform(0,tau)
    size = .012 + rng.random()**4 * .106
    r = rng.uniform(1.45,3.35)
    drop = make('DROPLETS','Drift %03d'%i,bead)
    start = (r*cos(a),.7*r*sin(a)+.25, rng.uniform(-.8,1))
    spread = rng.uniform(2,4.15)
    orbit = rng.uniform(.74,1.31)
    keys(drop,'location',(1,(start[0],start[1]-.62,start[2])),(51,start),
         (77,(1.97*cos(a),.2+1.97*sin(a),0)), (81,(1.97*cos(a),.2+1.97*sin(a),0)),
         (96,(spread*cos(a),.3+.64*spread*sin(a),rng.uniform(-.2,2.2))),
         (113,infinity(a+.53,orbit)),(132,infinity(a+1.27,orbit)),(151,infinity(a+2,.76)),
         (160,(1,.51,.05)))
    keys(drop,'scale',(1,size*.12),(54,size*.33),(77,size*.39),(81,size*.39),
         (92+rng.randrange(7),(size,size*rng.uniform(1.2,2.6),size)),(112,size),
         (143,size*.68),(rng.randint(148,160),0))
    drop.rotation_euler.z = a-pi/2

for i in range(12):
    a = i*tau/12
    points = [(radius*sin(t), radius*cos(t)-2,.13*cos(t*11))
              for t in np.linspace(-.19,.19,18) for radius in (2,2.08+.07*cos(t*14))]
    shard = make('SHARDS','Peeling glass %02d'%i,mesh('Arc',points,
                 [(k,k+1,k+3,k+2) for k in range(0,34,2)]),rim)
    shard.modifiers.new('Edge thickness','SOLIDIFY').thickness = .04
    edge = shard.modifiers.new('Polished edges','BEVEL')
    edge.width, edge.segments = .014, 3
    keys(shard,'location',(81,(2.1*cos(a),2.1*sin(a),.3)),
         (101,(3.6*cos(a),2.46*sin(a),.86)),(121,infinity(a+.34,1.18)),
         (145,infinity(a+1.48,.92)),(158,(1,.65,.1)))
    keys(shard,'rotation_euler',(81,(0,0,a-pi/2)),(118,(a*.5,a,.5-a)),(152,(a,2*a,2.1-a)))
    keys(shard,'scale',(81,0),(89,.72),(124,rng.uniform(.27,.48)),(155,0))

last = make('WHALE','Returning drop',bead)
keys(last,'location',(154,(2.71,2.42,1)),(164,(1.63,3.23,1)),(167,(1.42,2.91,1)),(170,(.9,2.5,1)))
keys(last,'scale',(152,0),(161,.083),(167,.048),(170,0))
for i,(pos, energy, width, height) in enumerate([((-3,5,4),370,5,1.7),((3,1,-3),470,3,.47),
                                                ((5,-2,3),140,1,4)]):
    data = bpy.data.lights.new('Strip light %d'%i, 'AREA')
    data.shape = 'RECTANGLE'
    data.size, data.size_y = width, height
    data.color = [(.67,.91,1),(.11,.83,1),(.08,.37,1)][i]
    theme(data, 'energy', energy, energy*.72)
    light = make('LIGHTS',data.name,data)
    light.location = pos
    light.rotation_euler = (-light.location).to_track_quat('-Z','Y').to_euler()
flash = bpy.data.lights.new('F087–092 • glint','POINT')
flash.shadow_soft_size = .12
keys(flash,'energy',(86,0),(87,3),(90,38),(92,4),(93,0))
make('LIGHTS',flash.name,flash).location = (1.64,.86,1.32)

# Keep the fog local to the scatter near the rift.
fog = bpy.data.materials.new('Water • suspended silt')
node, link = nodes_for(fog)
scatter = node('ShaderNodeVolumeScatter')
scatter.inputs['Color'].default_value = (.14,.58,.7,1)
theme(scatter.inputs['Density'],'default_value',.019,.008)
scatter.inputs['Anisotropy'].default_value = .36
link(scatter.outputs[0], node('ShaderNodeOutputMaterial').inputs['Volume'])
cloud = make('OCEAN','Light through water',sphere('Scatter volume'),fog,gate)
cloud.scale = (2.5,2.5,.47)
cloud.location.z = -.56

comp = bpy.data.node_groups.new('Underwater highlight rolloff','CompositorNodeTree')
scene.compositing_node_group = comp
comp.interface.new_socket(name='Image',in_out='OUTPUT',socket_type='NodeSocketColor')
result = comp.nodes.new('NodeGroupOutput')
result.location.x = 460
layers = comp.nodes.new('CompositorNodeRLayers')
layers.location.x = -280
glow = comp.nodes.new('CompositorNodeGlare')
glow.inputs['Type'].default_value = 'Fog Glow'
glow.inputs['Threshold'].default_value = 1.35
glow.inputs['Strength'].default_value = .28
glow.inputs['Size'].default_value = .28
comp.links.new(layers.outputs['Image'],glow.inputs['Image'])
comp.links.new(glow.outputs['Image'],result.inputs['Image'])
scene.frame_set(121)
bpy.context.preferences.filepaths.save_version = 0
temporary = ART/'glass-sea-gate.part.blend'
bpy.ops.wm.save_as_mainfile(filepath=str(temporary),compress=True)
temporary.replace(ART/'glass-sea-gate.blend')
print('Saved',len(scene.objects),'objects and',len(bpy.data.actions),'actions')
