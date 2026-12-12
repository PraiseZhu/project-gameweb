"""P 预览压缩助手：有损 WebP 重压 + 画质复核、字体子集化与身份/覆盖核验。

用法：
  p-compress-helper.py webp <source> <target> <quality>
  p-compress-helper.py subset <font> <target-woff2> <chars-file>
  p-compress-helper.py coverage <chars-file> <font> [<font>...]

全部以 JSON 打印到 stdout；退出码 3 = 环境缺依赖，2 = 素材/字体不合法，0 = 成功。
"""
import json
import os
import sys


def longpath(path):
    # Windows 原生 Python 进程对超过 260 字符（MAX_PATH）的绝对路径打不开文件，
    # 但仓库常挂在极深的虚拟工作区路径下，产物目录轻易破限。
    # 统一转 \\?\ 扩展长度路径前缀；非 Windows 或已是扩展路径时原样返回。
    if os.name != 'nt':
        return path
    full = os.path.abspath(path)
    if full.startswith('\\\\?\\'):
        return full
    if full.startswith('\\\\'):
        return '\\\\?\\UNC\\' + full.lstrip('\\')
    return '\\\\?\\' + full


def webp(source, target, quality):
    from PIL import Image, ImageChops, ImageStat, features

    if not features.check('webp'):
        raise ImportError()
    quality = int(quality)
    if not 1 <= quality <= 100:
        raise ValueError()
    with Image.open(source) as image:
        if getattr(image, 'n_frames', 1) != 1:
            raise ValueError()
        rgba = image.convert('RGBA')
    has_alpha = rgba.getchannel('A').getextrema()[0] < 255
    pixels = rgba if has_alpha else rgba.convert('RGB')
    # P 预览副本一律有损（pack-skill 口径：必须 lossless=False，不沿用切片期 alpha->lossless）
    pixels.save(target, 'WEBP', quality=quality, method=6, lossless=False, exact=True)
    with Image.open(target) as encoded:
        if encoded.format != 'WEBP' or encoded.size != pixels.size or getattr(encoded, 'n_frames', 1) != 1:
            raise ValueError()
        decoded = encoded.convert(pixels.mode)
    error = ImageStat.Stat(ImageChops.difference(pixels, decoded)).mean
    return dict(width=pixels.width, height=pixels.height, hasAlpha=has_alpha, lossless=False,
                quality=quality, method=6, meanAbsoluteError=error)


def _name(font, key):
    for record in font['name'].names:
        if record.nameID == key:
            try:
                return record.toUnicode()
            except Exception:
                continue
    return None


def font_identity(path):
    from fontTools.ttLib import TTFont

    with TTFont(path) as font:
        cmap = font.getBestCmap() or {}
        return dict(family=_name(font, 16) or _name(font, 1),
                    subfamily=_name(font, 17) or _name(font, 2),
                    weightClass=font['OS/2'].usWeightClass if 'OS/2' in font else None,
                    glyphs=len(cmap))


def subset(source, target, chars_file):
    import io
    import os
    from fontTools import subset as tools

    before = font_identity(source)
    chars = open(chars_file, encoding='utf-8').read()
    if not chars:
        raise ValueError()
    options = tools.Options()
    options.flavor = 'woff2'
    options.no_subset_tables += ['GSUB'] if False else []
    options.layout_features = ['*']
    options.hinting = False
    options.desubroutinize = True
    options.name_IDs = ['*']
    options.name_languages = ['*']
    options.notdef_outline = True
    font = tools.load_font(source, options)
    font.flavor = options.flavor
    sub = tools.Subsetter(options)
    sub.populate(text=chars)
    sub.subset(font)
    font.save(target)
    after = font_identity(target)
    if before['family'] != after['family'] or before['weightClass'] != after['weightClass']:
        raise ValueError('subset-font-identity')
    return dict(before=before, after=after, bytes=os.path.getsize(target))


def coverage(chars_file, fonts):
    from fontTools.ttLib import TTFont

    chars = {ord(c) for c in open(chars_file, encoding='utf-8').read()}
    union = set()
    per_font = []
    for path in fonts:
        with TTFont(path) as font:
            cmap = set((font.getBestCmap() or {}).keys())
        union |= cmap
        per_font.append(dict(font=path, covered=len(chars & cmap)))
    missing = sorted(chars - union)
    return dict(required=len(chars), missing=len(missing),
                missingSample=['%04x' % c for c in missing[:20]], perFont=per_font)


try:
    operation, *raw_args = sys.argv[1:]
    if operation == 'webp':
        args = [longpath(raw_args[0]), longpath(raw_args[1]), raw_args[2]]
        print(json.dumps(webp(args[0], args[1], args[2])))
    elif operation == 'subset':
        args = [longpath(raw_args[0]), longpath(raw_args[1]), longpath(raw_args[2])]
        print(json.dumps(subset(args[0], args[1], args[2])))
    elif operation == 'coverage':
        args = [longpath(raw_args[0])] + [longpath(path) for path in raw_args[1:]]
        print(json.dumps(coverage(args[0], args[1:])))
    else:
        sys.exit(2)
except ImportError:
    sys.exit(3)
except SystemExit:
    raise
except Exception:
    sys.exit(2)
