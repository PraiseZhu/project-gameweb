# B2-Font 真实容器测试夹具

这些文件由本项目测试用的原创几何路径生成，不来自下载、系统字体或游戏 Skill。中文和字母码位映射到诊断轮廓，不用于产品排版。

| 文件 | 轮廓及覆盖 |
| --- | --- |
| `one-page-variable.otf` | 带真实插值的 CFF2 OpenType，`wght` 100–900（默认 400），覆盖「首页金币」与 `A`。 |
| `one-page-static.otf` | CFF OpenType，静态 400，用于与静态 TTF 的排序对照。 |
| `one-page-variable.woff` | 独立生成的 WOFF 1，内层为有 `glyf`/`gvar` 的 TrueType，不是 OTF 或游戏字体的包装变体；`wght` 300–800（默认 400），覆盖「首页金币」与 `BC`。 |
| `e-copy-fixture.otf.base64` | 上述 CFF2 夹具的独立测试副本，将可见 ASCII 码点映射到同一个诊断轮廓，供 E 的英语消息和译文字形检查；测试时用 Node 解码。 |
| `instance-probe.ttf` | 原创合成可变 TTF：FontTools 从零构造，手写矩形轮廓的 `A`，三轴 `wght`/`XTRA`/`YTLC`（含命名实例与宽高变化），用于 #331 多轴实例解析与字形宽高真实测量回归。 |
| `instance-probe-wrong.ttf` | 原创合成静态 TTF：FontTools 从零构造，手写矩形轮廓 `A`、独立族名/PS 名，用于 #331 拒绝错误自定义字体回退的浏览器回归。 |
| `instance-probe-fallback.ttf` | 原创合成静态 TTF：FontTools 从零构造，手写矩形轮廓 `A`/`字`、独立族名/PS 名，用于 #331 声明补字回退与主资源缺失拦截回归。 |

生成时使用了本机既有 FontTools；`one-page-variable.otf`、`one-page-static.otf`、`one-page-variable.woff` 这三个原有文件另用 FreeType 直接打开并栅格化字形，核对了可变字重两端的轮廓和位图不同；新增的 `instance-probe*.ttf` 仅由 FontTools 从零合成并用于 Node/Chromium 合成回归，未声称做过 FreeType 位图核对。测试直接读取仓内二进制，只用 Node 和 one-page 既有解析器，不需要字体生成或渲染工具。
