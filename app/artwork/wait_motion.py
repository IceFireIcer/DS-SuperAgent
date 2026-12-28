"""Blocking for Wait for Me, in camera-plane metres (X right, Z up)."""

from bisect import bisect_right
from math import cos, radians, sin, tau

from mathutils import Euler, Vector


# Cubic handles and endpoint. The leading half-span is the water behind the tail at F1.
START = (1.61, 0.20, -1.03)
LOOPS = [
    ((1.00, 0.23, -1.03), (0.53, 0.31, -0.46), (0, 0.32, 0)),
    ((-0.62, 0.33, 0.54), (-1.14, 0.30, 1.18), (-1.94, 0.19, 1.18)),
    ((-2.60, 0.10, 1.18), (-2.94, -0.10, 0.56), (-2.94, -0.18, -0.08)),
    ((-2.94, -0.25, -0.81), (-2.50, -0.33, -1.32), (-1.88, -0.36, -1.32)),
    ((-1.18, -0.39, -1.32), (-0.57, -0.39, -0.49), (0, -0.36, 0)),
    ((0.57, -0.33, 0.49), (1.02, -0.22, 1.01), (1.58, -0.12, 1.01)),
    ((2.20, -0.02, 1.01), (2.55, 0.04, 0.57), (2.55, 0.08, 0.01)),
    ((2.55, 0.12, -0.57), (2.19, 0.17, -1.03), START),
    ((0.94, 0.23, -1.03), (0.35, 0.26, -0.32), (0.14, 0.15, 0.20)),
    ((-0.03, 0.05, 0.62), (0, 0, 1.13), (0, 0, 1.35)),
]


class Route:
    def __init__(self, daily=False):
        self.start = START
        self.segments = LOOPS
        self.points = [Vector(self.start)]
        self.length = [0.0]
        self.stops = [0.0]
        for handle_a, handle_b, end in self.segments:
            a, b, c, d = self.points[-1], Vector(handle_a), Vector(handle_b), Vector(end)
            for i in range(1, 101):
                t = i / 100
                u = 1 - t
                point = a * u**3 + b * (3 * u * u * t) + c * (3 * u * t * t) + d * t**3
                self.length.append(self.length[-1] + (point - self.points[-1]).length)
                self.points.append(point)
            self.stops.append(self.length[-1])
        s = self.stops
        self.timing = [
            (1, s[1] - 1.35),
            (14, s[1]),
            (32, s[2] - 0.46),
            (41, s[2] - 0.056),
            (46, s[2]),
            (53, s[2] + 0.032),
            (57, s[2] + 0.31),
            (66, s[3]),
            (77, s[4]),
            (87, s[5] - 1.50),
            (93, s[5] - 1.39),
            (101, s[5] - 1.36),
            (106, s[5] - 1.09),
            (113, s[5]),
            (123, s[6]),
            (131, s[7]),
            (139, s[8]),
            (146, s[9] - 0.52),
            (150, s[9]),
            (161, s[10]),
        ]
        self.poses = [(frame, frame) for frame in range(1, 166)]
        if daily:
            self.daily_swim()

    def daily_swim(self):
        # Advance by equal arc lengths. Sample the original poses at the
        # curve joins so the fins, pearl and wake stay with each turn.
        start = self.timing[0][1]
        finish = self.stops[-1]
        poses = [(start, 1)] + [(d, f) for f, d in self.timing if d in self.stops]
        self.timing = [(i + 1, start + (finish - start) * i / 47) for i in range(48)]
        self.poses = [(frame, sample(poses, distance)) for frame, distance in self.timing]
        # Finish the silhouette as the name fades in, just before docking.
        self.poses.extend([(49, 163), (50, 165)])

    def at(self, distance):
        i = min(len(self.length) - 1, max(1, bisect_right(self.length, distance)))
        t = (distance - self.length[i - 1]) / (self.length[i] - self.length[i - 1])
        return self.points[i - 1].lerp(self.points[i], max(0, min(1, t)))


def ease(a, b, frame):
    t = max(0, min(1, (frame - a) / (b - a)))
    return t * t * (3 - 2 * t)


def sample(keys, frame):
    """Monotone cubic interpolation with a horizontal tangent at a reversal."""
    if frame <= keys[0][0]:
        return keys[0][1]
    if frame >= keys[-1][0]:
        return keys[-1][1]
    i = next(k for k in range(len(keys) - 1) if frame < keys[k + 1][0])
    x, a = keys[i]
    y, b = keys[i + 1]
    t = (frame - x) / (y - x)
    return (
        a
        + (b - a) * t * t * (3 - 2 * t)
        + (y - x) * t * (1 - t) * ((1 - t) * slope(keys, i) - t * slope(keys, i + 1))
    )


def slope(keys, index):
    if index == len(keys) - 1:
        return 0
    x, a = keys[index]
    y, b = keys[index + 1]
    out = (b - a) / (y - x)
    if index == 0:
        return out
    w, prev = keys[index - 1]
    incoming = (a - prev) / (x - w)
    if incoming * out <= 0:
        return 0
    return 2 * incoming * out / (incoming + out)


# Head leads, with pitch measured upwards from the horizon. Positive yaw turns
# the nose toward the viewer, so the animal can reverse without going inverted.
YAW = [
    (1, 24),
    (21, 15),
    (38, 20),
    (44, 22),
    (51, 48),
    (55, 53),
    (63, 109),
    (71, 155),
    (79, 167),
    (89, 149),
    (98, 141),
    (106, 153),
    (119, 166),
    (123, 144),
    (130, 81),
    (137, 22),
    (145, 14),
    (151, 27),
    (158, 0),
]
PITCH = [
    (1, 23),
    (17, 31),
    (33, 12),
    (41, 4),
    (48, -9),
    (53, -12),
    (61, -52),
    (66, -43),
    (74, -2),
    (85, 21),
    (91, 9),
    (97, -2),
    (104, 15),
    (113, 33),
    (120, 10),
    (128, -47),
    (132, -38),
    (139, 18),
    (147, 36),
    (153, 20),
    (158, 0),
]
BANK = [
    (1, -8),
    (25, -15),
    (39, -4),
    (52, 9),
    (63, 27),
    (75, -8),
    (86, -2),
    (97, 8),
    (111, 16),
    (124, 9),
    (132, -26),
    (143, -7),
    (152, -14),
    (161, 0),
]


def heading(f):
    yaw, pitch, bank = (sample(track, f) for track in (YAW, PITCH, BANK))
    return Euler(tuple(map(radians, (bank, pitch, yaw))), 'XYZ')


def tail(f):
    strokes = 0.135 * sin(tau * (f - 3) / 18) * (1 - ease(30, 40, f))
    return strokes + sample(
        [
            (1, 0.08),
            (34, 0.07),
            (46, 0.035),
            (57, 0.16),
            (67, -0.16),
            (77, 0.15),
            (87, 0.07),
            (91, 0.10),
            (98, -0.25),
            (105, -0.12),
            (114, 0.13),
            (124, -0.08),
            (131, 0.21),
            (140, -0.12),
            (149, 0.18),
            (156, 0.11),
            (162, 0),
        ],
        f,
    )


def pose(f):
    fold = ease(145, 161, f)
    flap = tail(f)
    fins = sample(
        [
            (1, 0),
            (25, 9),
            (38, 30),
            (50, -23),
            (63, -31),
            (76, 12),
            (92, -18),
            (99, -21),
            (111, 11),
            (129, -18),
            (145, 7),
            (160, 0),
        ],
        f,
    )
    blink = sample([(1, 0), (41, 0), (43, 0.9), (46, 0), (99, 0), (102, 0.83), (105, 0)], f)
    return fold, flap, radians(fins), blink


def spine(f, rotation, fold):
    # Integrate unit tangent vectors in the travelling frame, keeping the
    # centreline length constant as the delayed peduncle catches up.
    inverse = rotation.to_matrix().transposed()
    neck = inverse @ heading(f - 1).to_matrix().col[0]
    points = [Vector((-0.24, 0, 0)) - 0.24 * neck]
    for i in range(8):
        s = (i + 0.5) / 8
        delay = 1 + 7 * s**1.7
        direction = heading(f - delay)
        direction.y -= 1.55 * s * tail(f + 3 * (1 - s))
        direction.z += 0.12 * s * sin(0.28 * f - 3 * s)
        bend = ease(54, 64, f) - ease(64, 76, f) - ease(119, 131, f) + ease(131, 142, f)
        direction.z -= 0.88 * s * s * bend
        direction.y += 0.55 * s * s * abs(bend)
        tangent = inverse @ direction.to_matrix().col[0]
        tangent = tangent.lerp(Vector((1, 0, 0)), fold).normalized()
        points.append(points[-1] + tangent * (1.22 / 8))
    return points


# The pearl is free of the whale's rig. Its last approach is deliberately
# independent of the brake, then it stays by the shoulder through the right turn.
FOLLOW = [
    (1, 2.64, -1.38),
    (14, 1.60, -1.01),
    (30, 0.63, -0.38),
    (39, 0.32, -0.21),
    (47, 0.10, -0.32),
    (57, -0.02, -0.62),
    (71, 0.16, -1.12),
    (83, 0.29, -1.18),
    (91, 0.27, -1.09),
    (97, 0.24, -0.94),
    (101, 0.16, -0.56),
    (105, -0.06, -0.17),
    (108, -0.23, 0.11),
]


# With no brake at the crossing, the pearl has to rise before the nose arrives.
DAILY_FOLLOW = [
    *FOLLOW[:7],
    (81, 0.29, -1.06),
    (94, 0.22, -0.35),
    (105, 0.04, 0.47),
    (112, 0.06, 0.80),
]


def pearl(f, center, daily=False):
    follow = DAILY_FOLLOW if daily else FOLLOW
    x, z = [sample([(pt[0], pt[i]) for pt in follow], f) for i in (1, 2)]
    effort = ease(1, 14, f) * (1 - ease(93, 107, f))
    point = Vector((x + 0.014 * effort * cos(f * 0.63), -1.32, z + 0.022 * effort * sin(f * 0.72)))
    side = sample(
        [
            (104, 0.30),
            (115, 0.14),
            (123, 0.45),
            (130, 0.82),
            (138, 0.64),
            (144, 0.90),
            (149, 1.15),
            (154, 1.04),
            (161, 0.54),
        ],
        f,
    )
    height = sample(
        [
            (103, 0.79),
            (115, 0.89),
            (123, 0.70),
            (130, 0.06),
            (139, -0.70),
            (145, -0.64),
            (150, -0.18),
            (155, 0.09),
            (161, 0.34),
        ],
        f,
    )
    together = center + Vector((side, -1.3, height))
    return point.lerp(together, ease(108, 112, f) if daily else ease(105, 110, f))
