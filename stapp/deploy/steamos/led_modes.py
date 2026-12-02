"""Steam Machine strip patterns. x is left to right, t is seconds since entry."""

from colorsys import hsv_to_rgb
from math import cos, exp, floor, sin, tau

MODES = {}


def mode(description):
    def register(pattern):
        MODES[pattern.__name__.replace("_", "-")] = pattern, description
        return pattern
    return register


def wave(cycles):
    return (1 - cos(tau * cycles)) / 2


def glow(distance, width):
    return exp(-(distance / width) ** 2)


def mix(dark, light, amount):
    return tuple(a + (b - a) * amount for a, b in zip(dark, light))


@mode("Two blue lights meet in the center and sweep back to the ends.")
def listening(x, t, i):
    radius = 1 - wave(t / 2)
    return mix((0, 2, 6), (0, 95, 255), glow(abs(2*x - 1) - radius, .19))


@mode("A violet cursor advances through the strip in discrete steps.")
def transcribing(x, t, i):
    phase = (x - floor(t * 5) / 8) % 1.125
    return mix((9, 0, 24), (175, 65, 255), max(0, 1 - phase * 4))


@mode("A cyan band opens and closes in a speech-like rhythm.")
def speaking(x, t, i):
    width = .12 + .49 * wave(t * 1.25) + .30 * wave(t * 1.9)
    level = min(1, max(0, (width - abs(2*x - 1)) * 6 + .5))
    return mix((0, 6, 12), (35, 205, 235), level)


@mode("A warm pilot light breathes in the middle of the droid's orange strip.")
def droid(x, t, i):
    return mix((255, 96, 8), (255, 170, 45), glow(x - .5, .25) * wave(t / 4))


@mode("One amber scanner sweeps from end to end.")
def scanner(x, t, i):
    return mix((4, 1, 0), (255, 82, 4), glow(x - wave(t / 2.8), .12))


@mode("Pink and blue comets pass each other, each trailing its own color.")
def twin_comets(x, t, i):
    pink = exp(-8 * ((t * .3 - x * .9) % 1))
    blue = exp(-8 * ((x * .9 + t * .3 + .5) % 1))
    return (240*pink, 30*pink + 105*blue, 68*pink + 182*blue)


@mode("A continuous rainbow drifts along the strip.")
def rainbow(x, t, i):
    return tuple(180*c for c in hsv_to_rgb((.85*x - .14*t) % 1, .95, 1))


@mode("Broad curtains of green and violet drift at different speeds.")
def aurora(x, t, i):
    green = wave(.72*x - t / 8) ** 2
    violet = wave(1.35*x + t / 13) ** 2
    return (4 + 86*violet, 12 + 158*green, 22 + 60*green + 115*violet)


@mode("Green rings pulse out of a bright central core.")
def reactor(x, t, i):
    radius = abs(2*x - 1)
    ring = wave(1.7*radius - t / 1.45) ** 4
    core = glow(radius, .16) * (.4 + .6*wave(t / 1.45))
    return (8 + 140*core, 16 + 110*core + 120*ring, 8 + 70*ring)


@mode("Uneven coals brighten from deep red to hot orange.")
def embers(x, t, i):
    heat = .55*wave(1.77*i + .53*t) + .45*wave(.63*i - .32*t)
    return (40 + 190*heat, 2 + 72*heat**3, 3*heat**4)


@mode("Ice-blue streaks accelerate from the center toward both ends.")
def warp(x, t, i):
    radius = abs(2*x - 1)
    travel = ((t / 1.65) % 1) ** 2
    tail = glow(radius - travel, .08 + .08*travel)
    return mix((1, 3, 10), (168, 210, 255), tail)


@mode("Turquoise crests roll across a deep blue base.")
def ocean(x, t, i):
    swell = wave(1.3*x - t / 3)
    foam = swell**7
    return (4 + 90*foam, 20 + 104*swell + 65*foam, 65 + 83*swell + 33*foam)


@mode("A white meteor crosses the strip with a fading copper tail, then pauses.")
def meteor(x, t, i):
    behind = (t / 2.5 % 1) * 1.8 - x
    if behind < 0:
        return (3, 1, 0)
    return (3 + 240*exp(-7*behind), 1 + 185*exp(-14*behind), 165*exp(-27*behind))


@mode("Two soft red beats followed by a rest.")
def heartbeat(x, t, i):
    phase = t % 2.1
    beat = glow(phase - .3, .12) + .66*glow(phase - .64, .15)
    return (10 + 218*beat, 1 + 18*beat, 3 + 18*beat)


@mode("A green binary counter ticks upward, least significant bit on the right.")
def binary(x, t, i):
    bit = floor(t * 2) >> i & 1
    return (20, 190, 64) if bit else (0, 5, 1)


@mode("Scattered yellow-green points glow and fade on their own schedules.")
def fireflies(x, t, i):
    flash = wave(i * .618 + t * (.21 + .045*(i % 5))) ** 12
    return (2 + 178*flash, 5 + 182*flash, 1 + 15*flash)


@mode("A slow wash of rose and gold spreads from one horizon.")
def sunrise(x, t, i):
    dawn = max(0, min(1, 1.65*wave(t / 14) - .65*x))
    return (12 + 216*dawn, 3 + 126*dawn**2, 25 + 52*sin(dawn * tau / 2))


@mode("Four colored meter bars rise and fall at different tempos.")
def equalizer(x, t, i):
    band = min(3, floor(x * 4))
    height = .15 + .85*wave(band * .23 + t * (.37 + band*.09))
    level = min(1, max(.035, (height - (x*4 - band)) * 4 + .5))
    colors = ((0, 204, 123), (48, 177, 235), (213, 160, 20), (213, 61, 110))
    return tuple(c*level for c in colors[band])


@mode("Magenta and indigo waves cross to make moving interference bands.")
def plasma(x, t, i):
    interference = wave(1.7*x + .4*sin(t + x*4) - .22*t)
    return (30 + 166*interference, 4 + 24*wave(x + .4*t), 68 + 126*wave(x*.9 - t*.3))


@mode("A dark shadow passes across a strip of gold, edged by a pale corona.")
def eclipse(x, t, i):
    distance = abs(x - (-.35 + 1.7*wave(t / 7)))
    sun = min(1, max(0, (distance - .14) / .12))
    rim = glow(distance - .25, .055)
    return (4 + 183*sun + 60*rim, 2 + 77*sun + 73*rim, 2 + 5*sun + 62*rim)


def frame(name, elapsed, count):
    pattern, _ = MODES[name]
    return [
        tuple(round(c) for c in pattern(i / max(1, count - 1), elapsed, count - 1 - i))
        for i in range(count)
    ]
