"""Reopen and render the four RGBA passes, or the two silent studies.

From app/artwork, after building the scenes with build_wait_for_me.py:
blender -b wait-for-me.blend --python-exit-code 1 -P render_wait_for_me.py
node build_startup_sound.mjs
node encode_startup_webp.mjs --previews

For a size estimate, append -- --proof to the Blender command and replace
--previews with --proof. Use -- --resume to render the missing frames.
For the silent studies, run only the Blender command on render/wait-clay.blend.
"""

import json
from pathlib import Path
import subprocess
import sys

import bpy
import numpy as np

ART = Path(__file__).resolve().parent
STUDY = bpy.path.basename(bpy.data.filepath) == 'wait-clay.blend'
PROOF = '--proof' in sys.argv
RESUME = '--resume' in sys.argv


def configure_device():
    cycles = bpy.context.preferences.addons['cycles'].preferences
    available = {item[0] for item in cycles.get_device_types(bpy.context)}
    for api in ('OPTIX', 'CUDA', 'METAL', 'HIP'):
        if api not in available:
            continue
        cycles.compute_device_type = api
        devices = cycles.get_devices_for_type(api)
        if any(device.type == api for device in devices):
            for device in devices:
                device.use = device.type == api
            return 'GPU'
    return 'CPU'


def projected_bounds(objects, graph):
    # Orthographic projection looking along +Y. Include both flukes and fins,
    # even when they are edge-on. Use the SVG plane once the skin has dissolved.
    points = []
    for original in objects:
        obj = original.evaluated_get(graph)
        if obj.hide_render:
            continue
        xyz = np.empty(len(obj.data.vertices) * 3, dtype='f')
        obj.data.vertices.foreach_get('co', xyz)
        matrix = np.array(obj.matrix_world)
        points.append(xyz.reshape(-1, 3) @ matrix[:3, :3].T + matrix[:3, 3])
    if not points:
        return [-0.96, 0.96, 0.783, 1.917]
    xyz = np.concatenate(points)
    left, bottom = xyz.min(axis=0)[[0, 2]]
    right, top = xyz.max(axis=0)[[0, 2]]
    return [float(left), float(right), float(bottom), float(top)]


def render(scene, folder, frames):
    bpy.context.window.scene = scene
    prefix = scene.name + ' '
    settle = scene.timeline_markers['Settle'].frame
    built = Path(bpy.data.filepath).stat().st_mtime_ns
    camera = scene.camera
    assert camera.data.type == 'ORTHO' and camera.data.ortho_scale == 16
    assert not camera.animation_data and not camera.data.animation_data
    assert scene.frame_start == 1 and scene.frame_end == frames and scene.render.fps == 30
    assert (scene.render.resolution_x, scene.render.resolution_y) == (1920, 1080)
    assert scene.render.resolution_percentage == 100 and not scene.render.use_border
    root = scene.objects[prefix + 'Travel']
    rig = scene.objects[prefix + 'Whale • controls']
    spine = rig.pose.bones['Spine.12'].constraints[0]
    assert spine.type == 'SPLINE_IK' and spine.chain_count == 12 and spine.target
    parts = [obj for obj in scene.objects if obj.type == 'MESH' and obj.find_armature() == rig]
    assert len(parts) == 10 and all(obj.data.shape_keys for obj in parts)
    for obj in parts:
        obj.modifiers['Porcelain'].levels = obj.modifiers['Porcelain'].render_levels
    orb = scene.objects[prefix + 'Pearl']
    mark = scene.objects[prefix + 'Signature • whale.svg']
    assert abs(mark.location.x) < 1e-6 and abs(mark.location.z - 1.35) < 1e-6
    assert abs(mark.dimensions.x - 1.92) < 1e-6
    if not STUDY:
        sea = scene.objects[prefix + 'Sea']
        sea.hide_render = True
        scene.render.film_transparent = True
        scene.render.image_settings.color_mode = 'RGBA'
        assert len([obj for obj in scene.objects if obj.type == 'LIGHT']) == 3
        assert all(
            scene.objects[prefix + name].modifiers[0].type == 'NODES' for name in ('Return stroke', 'Thread')
        )
        image = next(n.image for n in sea.active_material.node_tree.nodes if n.type == 'TEX_IMAGE')
        image.save(filepath=str(folder / 'ocean.png'))
    proof = (
        {24, 45, 76, 93, 94, 95, 105, 132, 139, 140, 141, 161, 165}
        if frames == 180
        else {11, 15, 22, 25, 39, 40, 41, 46, 48, 49, settle}
    )
    samples = []
    for frame in range(1, frames + 1):
        scene.frame_set(frame)
        graph = bpy.context.evaluated_depsgraph_get()
        assert spine.is_valid and tuple(root.scale) == (1, 1, 1)
        bounds = projected_bounds(parts, graph)
        assert (bounds[1] - bounds[0]) * 1.20 / 16 <= 0.18
        samples.append(
            dict(
                frame=frame,
                bounds=bounds,
                center=list(root.matrix_world.translation),
                pearl=list(orb.location),
            )
        )
        if frame > settle:
            continue
        path = folder / f'{frame:04}.png'
        # A proof can share its directory with frames from an older cut.
        if (PROOF and frame not in proof) or (RESUME and path.exists() and path.stat().st_mtime_ns >= built):
            continue
        scene.render.filepath = str(path.with_suffix('.part.png'))
        bpy.ops.render.render(write_still=True)
        Path(scene.render.filepath).replace(path)
    if frames == 60:
        # Compare the projected swim up to the two-frame dissolve into the SVG.
        centers = np.array([s['center'] for s in samples[: settle - 2]])[:, [0, 2]]
        steps = np.linalg.norm(np.diff(centers, axis=0), axis=1)
        assert steps.min() > 0.95 * steps.max() > 0, 'Uneven daily swim'
    (folder / 'motion.json').write_text(json.dumps(samples), encoding='utf8')
    widths = [(s['bounds'][1] - s['bounds'][0]) / 0.16 for s in samples]
    print(scene.name, 'maximum projected width (%)', round(max(widths), 3), flush=True)


def encode(folder, name, frames, settle):
    target = ART / f'wait-for-me-{name}-clay.mp4'
    temp = target.with_suffix('.part.mp4')
    # Use identical intra frames at a fixed quantizer for the held pose.
    # Inter-prediction can change even the last two copies of a still.
    subprocess.run(
        [
            'ffmpeg',
            '-hide_banner',
            '-loglevel',
            'error',
            '-y',
            '-framerate',
            '30',
            '-start_number',
            '1',
            '-i',
            str(folder / '%04d.png'),
            '-an',
            '-vf',
            f'trim=end_frame={settle},tpad=stop_mode=clone:stop={frames - settle},format=yuv420p',
            '-frames:v',
            str(frames),
            '-c:v',
            'libx264',
            '-preset',
            'slow',
            '-qp',
            '13',
            '-force_key_frames',
            f'expr:gte(n,{settle - 1})',
            '-movflags',
            '+faststart',
            str(temp),
        ],
        check=True,
    )
    temp.replace(target)


if __name__ == '__main__':
    shots = ['Daily', 'Intro']
    if not STUDY:
        shots += ['Daily-light', 'Intro-light']
    if not bpy.app.background or set(bpy.data.scenes.keys()) != set(shots):
        raise RuntimeError('Open the V4 file in a background process.')
    device = configure_device()
    for name in shots:
        frames = 60 if name.startswith('Daily') else 180
        scene = bpy.data.scenes[name]
        scene.cycles.device = device
        folder = ART / 'render' / ('wait' if STUDY else 'film') / name.lower()
        folder.mkdir(parents=True, exist_ok=True)
        render(scene, folder, frames)
        if STUDY and not PROOF:
            encode(folder, name.lower(), frames, scene.timeline_markers['Settle'].frame)
