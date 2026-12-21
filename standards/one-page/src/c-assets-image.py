import json
import math
import os
import re
import sys
import xml.etree.ElementTree as ET


def fs_path(path):
    if os.name != 'nt':
        return path
    resolved = os.path.abspath(os.fspath(path))
    sep = chr(92)
    prefix = sep + sep + '?' + sep
    if resolved.startswith(prefix):
        return resolved
    if resolved.startswith(sep + sep):
        return prefix + 'UNC' + sep + resolved[2:]
    return prefix + resolved


def svg(path):
    path = fs_path(path)
    raw = open(path, encoding='utf-8').read()
    if re.search(r'<!|<\?', raw):
        raise ValueError()
    root = ET.fromstring(raw)
    ns = '{http://www.w3.org/2000/svg}'
    tags = 'svg g defs path rect circle ellipse line polyline polygon clipPath linearGradient radialGradient stop'.split()
    attrs = ('id width height viewBox x y x1 y1 x2 y2 cx cy fx fy r rx ry d points '
             'fill fill-rule fill-opacity stroke stroke-width stroke-opacity stroke-dasharray stroke-dashoffset '
             'stroke-linecap stroke-linejoin stroke-miterlimit transform opacity clip-path clip-rule clipPathUnits '
             'gradientUnits gradientTransform offset stop-color stop-opacity preserveAspectRatio').split()
    if root.tag != ns + 'svg':
        raise ValueError()
    ids = {item.get('id') for item in root.iter() if item.get('id')}
    for item in root.iter():
        if item.tag not in {ns + tag for tag in tags} or (item.text or '').strip() or (item.tail or '').strip():
            raise ValueError()
        for name, value in item.attrib.items():
            if name not in attrs or not re.fullmatch(r'[\w\s.#(),+%\-]*', value, re.ASCII):
                raise ValueError()
            if '(' in value and name in ('fill', 'stroke', 'clip-path'):
                match = re.fullmatch(r'url\(#([\w.-]+)\)', value)
                color = re.fullmatch(r'rgba?\([0-9.,%\s]+\)', value)
                if not (match and match[1] in ids) and not color:
                    raise ValueError()
    box = [float(part) for part in re.split(r'[\s,]+', root.attrib['viewBox'].strip())]
    if len(box) != 4 or not all(map(math.isfinite, box)):
        raise ValueError()
    width, height = (float(root.attrib[key].removesuffix('px')) for key in ('width', 'height'))
    if not all(math.isfinite(n) and n > 0 for n in (width, height)) or [width, height] != box[2:]:
        raise ValueError()
    return dict(width=width, height=height)


def webp(source, target, force_lossless):
    from PIL import Image, ImageChops, ImageStat, features

    if not features.check('webp'):
        raise ImportError()
    source = fs_path(source)
    target = fs_path(target)
    with Image.open(source) as image:
        if image.format != 'PNG' or getattr(image, 'n_frames', 1) != 1:
            raise ValueError()
        rgba = image.convert('RGBA')
    has_alpha = rgba.getchannel('A').getextrema()[0] < 255
    lossless = has_alpha or force_lossless
    pixels = rgba if has_alpha else rgba.convert('RGB')
    pixels.save(target, 'WEBP', quality=90, method=6, lossless=lossless, exact=True)
    with Image.open(target) as encoded:
        if encoded.format != 'WEBP' or encoded.size != pixels.size or getattr(encoded, 'n_frames', 1) != 1:
            raise ValueError()
        decoded = encoded.convert(pixels.mode)
    if lossless and pixels.tobytes() != decoded.tobytes():
        raise ValueError()
    error = ImageStat.Stat(ImageChops.difference(pixels, decoded)).mean
    return dict(width=pixels.width, height=pixels.height, hasAlpha=has_alpha, lossless=lossless,
                quality=90, method=6, meanAbsoluteError=error)


def png(source):
    from PIL import Image

    source = fs_path(source)
    with Image.open(source) as image:
        if image.format != 'PNG' or getattr(image, 'n_frames', 1) != 1:
            raise ValueError()
        rgba = image.convert('RGBA')
        if rgba.getchannel('A').getextrema()[0] == 255:
            raise ValueError()
        return dict(width=rgba.width, height=rgba.height, hasAlpha=True, lossless=True)


def resample(source, target, width, height, mode):
    # Resample a locale master image to the approved base pixel size (2026-12-14 ruling).
    # cover: scale-to-fill then center-crop (FILL); contain: scale-to-fit centered on transparent pad (FIT).
    # Encoding chain matches webp(): alpha lossless, opaque q90.
    from PIL import Image, ImageChops, ImageStat

    width, height = int(width), int(height)
    if width < 1 or height < 1 or mode not in ('cover', 'contain'):
        raise ValueError()
    source = fs_path(source)
    target = fs_path(target)
    with Image.open(source) as image:
        if image.format != 'PNG' or getattr(image, 'n_frames', 1) != 1:
            raise ValueError()
        rgba = image.convert('RGBA')
    rw, rh = rgba.width, rgba.height
    scale = max(width / rw, height / rh) if mode == 'cover' else min(width / rw, height / rh)
    scaled = rgba.resize((max(1, round(rw * scale)), max(1, round(rh * scale))), Image.LANCZOS)
    canvas = Image.new('RGBA', (width, height))
    canvas.paste(scaled, ((width - scaled.width) // 2, (height - scaled.height) // 2),
                 scaled if scaled.mode == 'RGBA' else None)
    rgba = canvas
    has_alpha = rgba.getchannel('A').getextrema()[0] < 255
    lossless = has_alpha
    pixels = rgba if has_alpha else rgba.convert('RGB')
    pixels.save(target, 'WEBP', quality=90, method=6, lossless=lossless, exact=True)
    with Image.open(target) as encoded:
        if encoded.format != 'WEBP' or encoded.size != pixels.size or getattr(encoded, 'n_frames', 1) != 1:
            raise ValueError()
        decoded = encoded.convert(pixels.mode)
    if lossless and pixels.tobytes() != decoded.tobytes():
        raise ValueError()
    error = ImageStat.Stat(ImageChops.difference(pixels, decoded)).mean
    return dict(width=pixels.width, height=pixels.height, hasAlpha=has_alpha, lossless=lossless,
                quality=90, method=6, meanAbsoluteError=error)


def dividers(source):
    # Vertical divider scan for invisible-container ceilings (2026-12-16 Lead ruling):
    # bright/dark thin columns baked into strip backgrounds are real visual boundaries.
    # A divider column: mean luminance in the strip middle band deviates strongly from
    # the local horizontal baseline, is thin (1-4px), and vertically uniform.
    from io import BytesIO
    from PIL import Image
    source = fs_path(source)
    im = Image.open(source).convert('RGB')
    w, h = im.size
    if w < 8 or h < 8:
        return {'dividers': []}
    px = im.load()
    y0, y1 = int(h * 0.25), int(h * 0.85)
    band = max(1, y1 - y0)
    lum = {}
    for x in range(w):
        col = [sum(px[x, y]) / 3.0 for y in range(y0, y1)]
        lum[x] = sum(col) / band
    baseline = sorted(lum.values())[len(lum) // 2]
    edge = max(2, int(w * 0.03))
    found = []
    for x in range(1, w - 1):
        if x < edge or x >= w - edge:
            continue
        dev = lum[x] - baseline
        if abs(dev) < 30:
            continue
        # thin: neighbors within 2px return near baseline
        flank = (lum.get(x - 2, baseline) + lum.get(x + 2, baseline)) / 2
        if abs(flank - baseline) > 18:
            continue
        # vertical presence: most band rows share the deviation sign beyond half magnitude
        col = [sum(px[x, y]) / 3.0 for y in range(y0, y1)]
        sign = 1 if dev > 0 else -1
        hits = sum(1 for v in col if (v - baseline) * sign > abs(dev) * 0.4)
        if hits < band * 0.6:
            continue
        found.append({'x': x, 'deviation': round(dev, 1)})
    # group contiguous columns into single dividers, keep strongest deviation
    groups = []
    for item in found:
        if groups and item['x'] - groups[-1][-1]['x'] <= 1:
            groups[-1].append(item)
        else:
            groups.append([item])
    out = []
    for g in groups:
        if len(g) > 4:
            continue
        peak = max(g, key=lambda it: abs(it['deviation']))
        out.append({'x': peak['x'], 'width': len(g), 'deviation': peak['deviation']})
    return {'dividers': out, 'width': w, 'height': h}


try:
    operation, source, *args = sys.argv[1:]
    if operation == 'resample':
        print(json.dumps(resample(source, args[0], args[1], args[2], args[3])))
    else:
        print(json.dumps(svg(source) if operation == 'svg' else png(source) if operation == 'png' else dividers(source) if operation == 'dividers' else webp(source, args[0], args[1] == 'true')))
except ImportError:
    sys.exit(3)
except Exception:
    sys.exit(2)
