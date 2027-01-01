"""Bake the ocean behind the transparent performance, using the project's packed water maps."""

from pathlib import Path

import bpy
import numpy as np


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
        pad[axis] = (radius + 1, radius)
        integral = np.cumsum(np.pad(field, pad), axis=axis, dtype='d')
        field = (
            np.take(integral, range(2 * radius + 1, integral.shape[axis]), axis=axis)
            - np.take(integral, range(field.shape[axis]), axis=axis)
        ) / (2 * radius + 1)
    return field


def sample(texture, u, v):
    w, h = texture.size
    pixels = np.empty(h * w * 4, dtype='f')
    texture.pixels.foreach_get(pixels)
    return pixels.reshape(h, w, 4)[
        (v.clip(0, 1) * (h - 1)).astype(int), (u.clip(0, 1) * (w - 1)).astype(int), :3
    ]


def fade(x):
    x = np.clip(x, 0, 1)
    return x * x * (3 - 2 * x)


def ocean(day):
    surface_name = 'Bright surface' if day else 'Deep surface'
    source = Path(__file__).with_name('glass-sea-gate.blend')
    with bpy.data.libraries.load(str(source)) as (_, data):
        data.images = [surface_name, 'Sand']
    water, sand = data.images
    y, x = np.mgrid[0:1:1080j, 0:1:1920j].astype('f')
    z = 1 - y
    # Integrate the scattered light beneath the rippled surface into the
    # plate. A wider penumbra at depth leaves a quiet area for the crossing.
    angle = (x + 0.035) / (0.72 + z)
    shafts = np.zeros_like(x)
    for azimuth, width, amount in [
        (0.095, 0.027, 0.30),
        (0.174, 0.011, 0.09),
        (0.225, 0.049, 0.24),
        (0.305, 0.009, 0.17),
        (0.352, 0.026, 0.28),
        (0.42, 0.012, 0.15),
        (0.447, 0.005, 0.08),
        (0.541, 0.041, 0.21),
        (0.72, 0.02, 0.11),
    ]:
        shafts += amount * np.exp(-(((angle - azimuth) / (width + z * z * 0.046)) ** 2))
    shafts *= (0.86 + 0.08 * np.sin(angle * 127) + 0.06 * np.sin(angle * 314)) * np.exp(-3 * z)
    scatter = np.exp(-(((angle - 0.37) / 0.49) ** 2) - 2.4 * z)
    glow = np.exp(-(((x - 0.44) / 0.47) ** 2) - ((y - 0.55) / 0.55) ** 2)
    if day:
        color = [0.163, 0.558, 0.77] + (0.49 * glow + 0.57 * y + 0.25 * x)[..., None] * [0.315, 0.199, 0.157]
        color += (scatter * 0.48 + shafts)[..., None] * [0.77, 0.32, 0.23]
    else:
        color = [0.002, 0.009, 0.035] + (0.22 * glow + 0.19 * y**2)[..., None] * [0.036, 0.205, 0.457]
        color += (0.24 * scatter + shafts * 0.68)[..., None] * [0.138, 0.43, 0.60]
    ceiling = sample(water, x, 1 - z * (6.3 if day else 4.5))
    ceiling = smooth_rgb(ceiling, 1)
    amount = 0.67 if day else 0.53
    color += (ceiling - color) * (amount * fade(1 - z * (6.6 if day else 4.8)))[..., None]
    # Refract two superimposed waves onto a receding, slightly defocused floor.
    distance = np.maximum(0.03, 0.43 - y)
    u = (x - 0.43) * 12 / distance
    v = 8 / distance
    warp = np.cos(1.75 * u + 0.4 * v) + np.sin(1.35 * v)
    wave = np.sin(u + np.cos(v + warp)) + np.sin(v + 0.64 * np.sin(u + warp))
    lace = smooth(np.exp(-np.abs(wave) * 9) + 0.5 * np.exp(-np.abs(wave) * 3), 3)
    lace *= fade((distance - 0.09) / 0.33) * np.exp(-(((x - 0.48) / 0.39) ** 2))
    if day:
        bed = smooth_rgb(sample(sand, x, y * 3.8), 2)
        color += (bed - color) * (0.64 * fade(1 - 3.8 * y))[..., None]
    color += lace[..., None] * ([0.16, 0.13, 0.08] if day else [0.009, 0.032, 0.054])
    if not day:
        color *= np.array([0.39, 0.46, 0.73]) + (0.53 * y**5)[..., None]
    rng = np.random.default_rng(311)
    for _ in range(126):
        a, b = rng.integers(26, (1894, 1054))
        patch = color[b - 24 : b + 25, a - 24 : a + 25]
        radius = 0.75 + 6.3 * rng.random() ** 3
        axis = np.arange(-24, 25) / radius
        disk = np.exp(-(axis[:, None] ** 2 + axis**2))
        patch += disk[..., None] * rng.uniform(0.025, 0.15) * (1 if day else 0.19)
    # Stable sub-LSB dither before storing the linear plate as sRGB.
    color = np.where(color < 0.0031308, 12.92 * color, 1.055 * color ** (1 / 2.4) - 0.055)
    color += rng.uniform(-0.002, 0.002, x.shape)[..., None]
    return packed_image('First light' if day else 'Midnight', np.dstack([color.clip(0, 1), np.ones_like(x)]))


def smooth_rgb(field, radius):
    return np.stack([smooth(channel, radius) for channel in field.transpose(2, 0, 1)], axis=2)
