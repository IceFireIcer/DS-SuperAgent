"""Render from a reopened scene. Example (in app/artwork):
blender -b glass-sea-gate.blend --python-exit-code 1 -P render_startup_animation.py -- --mode lookdev
Use --mode board for the animatic and --mode master for both full sequences.
"""
import argparse
from pathlib import Path
import sys
import time

import bpy

parser = argparse.ArgumentParser()
parser.add_argument('--mode', choices=('lookdev', 'board', 'master'), default='lookdev')
parser.add_argument('--theme', choices=('midnight-abyss', 'morning-lagoon'))
parser.add_argument('--frames', type=int, nargs='+')
parser.add_argument('--resume', action='store_true')
options = parser.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
art = Path(bpy.data.filepath).parent
scene = bpy.context.scene
assert scene.name == 'DS SuperAgent Glass Sea Gate' and scene.camera
assert scene.render.engine == 'CYCLES' and scene.cycles.samples == 256
assert scene.frame_start == 1 and scene.frame_end == 180 and scene.render.fps == 30
assert len(bpy.data.collections['DROPLETS'].objects) == 180
assert len(bpy.data.collections['SHARDS'].objects) == 12
assert all(bpy.data.images[name].packed_file for name in ['whale.png', 'Lagoon', 'Abyss'])
assert scene.camera.animation_data.action and scene.camera.data.animation_data.action
assert bpy.data.objects['Infinity • original SVG'].data.shape_keys.animation_data.action
cycles = bpy.context.preferences.addons['cycles'].preferences
for api in ('OPTIX', 'CUDA', 'METAL', 'HIP'):
    if api not in {x[0] for x in cycles.get_device_types(bpy.context)}:
        continue
    cycles.compute_device_type = api
    devices = cycles.get_devices_for_type(api)
    if not any(d.type == api for d in devices):
        continue
    for device in devices:
        device.use = device.type == api
    scene.cycles.device = 'GPU'
    scene.cycles.denoising_use_gpu = True
    scene.render.compositor_device = 'GPU'
    print('Cycles', api, [d.name for d in devices if d.use], flush=True)
    break

keys = [12, 42, 72, 91, 121, 154, 180]
frames = options.frames or (keys if options.mode == 'lookdev' else range(1,181))
if options.mode != 'master':
    scene.render.resolution_percentage = 50 if options.mode == 'lookdev' else 25
    scene.cycles.samples = 12 if options.mode == 'lookdev' else 3
    scene.cycles.adaptive_min_samples = 2
if options.mode == 'board':
    scene.render.use_compositing = False
    scene.cycles.use_denoising = False

for day, theme in enumerate(('midnight-abyss', 'morning-lagoon')):
    if options.theme and theme != options.theme:
        continue
    scene['Theme'] = day
    scene.update_tag()
    bpy.context.view_layer.update()
    print(theme, 'light', bpy.data.lights['Strip light 0'].energy, flush=True)
    if options.mode != 'lookdev':
        # Keep refraction in the film. Composite the large stationary plate
        # separately for the MP4 and CSS to preserve the WebP bit budget.
        scene.objects['Sunlit water and seabed'].visible_camera = False
        # Cycles denoises RGB, but the scatter alpha itself remains stochastic.
        # Only refracted rays need the volume when the plate is separate.
        scene.objects['Light through water'].visible_camera = False
        destination = art / ('render' if options.mode == 'master' else 'board') / theme
        destination.mkdir(exist_ok=True, parents=True)
        bpy.data.images['Lagoon' if day else 'Abyss'].save(filepath=str(destination/'ocean.png'))
    for frame in frames:
        if not 1 <= frame <= 180:
            raise ValueError('Frame outside 1–180')
        if options.mode == 'lookdev':
            path = art / 'lookdev' / f'glass-sea-gate-{theme}-f{frame:03}.png'
        else:
            path = art / ('render' if options.mode == 'master' else 'board') / theme / f'frame_{frame:04}.png'
        path.parent.mkdir(exist_ok=True, parents=True)
        if options.resume and path.exists() and path.stat().st_size > 0 and path.stat().st_mtime > max(
                Path(bpy.data.filepath).stat().st_mtime, Path(__file__).stat().st_mtime):
            continue
        scene.frame_set(frame)
        start = time.monotonic()
        temporary = path.with_suffix('.part.png')
        scene.render.filepath = str(temporary)
        bpy.ops.render.render(write_still=True)
        temporary.replace(path)
        print(f'Frame {frame} {theme} {time.monotonic()-start:.2f}s', flush=True)
