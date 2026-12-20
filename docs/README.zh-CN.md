<h1 align="center"><a href="https://yang1703cyn.github.io/ink-bloom/"><img src="media/hero.webp" width="100%" alt="手从哈尔施塔特的照片上划过，墨在纸里晕开，同一处风景的水墨画从墨里显出来，落下红印；再划几笔，罩上淡淡的赭石和花青"></a></h1>

<h3 align="center">手从照片上划过去，<br>墨晕开，干了就是一幅中国画。</h3>

<p align="center">
<a href="https://yang1703cyn.github.io/ink-bloom/"><b>在线试一试</b></a> · <a href="#画你自己的照片"><b>安装</b></a> · <a href="../README.md"><b>English</b></a>
</p>

<br>

这是一个 Claude skill，加一个很小的 WebGL2 播放器。给它一张照片，它在你自己的电脑上把这张照片画成中国画，再做成一个网页：墨按流体在宣纸里走，手划到哪里，照片就在哪里化成画。不用 API 密钥，照片不上传，播放器零依赖。

<br>

## 是画出来的，不是滤镜

<img src="media/pairs.webp" width="100%" alt="六张照片和它们的画：水墨的湖边小镇，青绿的漓江峰林，水墨的夜街，工笔的丹顶鹤和荷花，浅绛的渔舟">

滤镜会留下照片里的每一片叶子，画家却会舍掉大半。所以模型看不到清晰的原照片，只拿到一小张大形，笔触要它自己找。画完再和照片逐边比对，走了形就重画，最后对齐：你指尖下的塔尖，就是画里的塔尖。它毕竟是在作画，会略去一些东西，偶尔也会添一点，发布前请看一眼。

<br>

## 五种画法

<p align="center">
<a href="https://yang1703cyn.github.io/ink-bloom/#lijiang"><img src="media/lijiang.webp" width="49.6%" alt="云雾里的峰林化成青绿山水"></a>
<a href="https://yang1703cyn.github.io/ink-bloom/#lotus"><img src="media/lotus.webp" width="49.6%" alt="荷花化成工笔"></a>
<a href="https://yang1703cyn.github.io/ink-bloom/#crane"><img src="media/crane.webp" width="49.6%" alt="丹顶鹤化成工笔"></a>
<a href="https://yang1703cyn.github.io/ink-bloom/#cat"><img src="media/cat.webp" width="49.6%" alt="小猫化成水墨"></a>
</p>

| | | 适合 |
|---|---|---|
| **水墨** `ink` | 墨、水和大片留白 | 什么都行 |
| **浅绛** `qianjiang` | 先画水墨，再罩淡淡的赭石、花青和草绿 | 城镇、街巷、大景 |
| **青绿** `qinglu` | 同一幅水墨，再罩赭石、石绿、石青，宋人山水的颜色 | 山水 |
| **工笔** `gongbi` | 先勾墨线，再层层罩色 | 动物、花鸟 |
| **没骨** `mogu` | 不勾线，直接用色 | 花果 |

浅绛和青绿照老规矩来：先有水墨，再上颜色。所以不多花时间，网页上看到的也是同一幅画在你手下慢慢着色。

画完一幅接着划，下一种画法会从新的墨里出来。

<br>

## 画你自己的照片

在 Claude Code，或任何支持 skill 的工具里安装：

```bash
npx skills add Yang1703cyn/ink-bloom
```

然后用自己的话说：

> 把这张照片变成中国画，要手划过去墨晕开的那种。

Claude 会看照片、选画法、作画、拿画和照片比对，再在电脑和手机尺寸上各试一遍，最后放进你的页面。

| 你的电脑 | 谁来画 |
|---|---|
| Apple 芯片，16 GB 内存 | FLUX.2 klein 4B 在本机画。M5 上一幅约 1.5 分钟，在水墨上加浅绛、青绿不再多花时间；第一次下载 4.6 GB |
| Linux + NVIDIA 显卡 | 同一个模型，*还没有实测* |
| 其他电脑 | 内置画法：先染淡墨，再用干笔顺着物形皴擦，最后勾线，任何处理器都能跑，一幅五到十秒。它只照着照片画，不会多画出照片里没有的东西，所以街道、建筑这类不能走样的题材，在 Mac 上也更适合用它（`--engine brush`），上面那幅夜街就是它画的。它比模型舍得少一些；没骨只适合花卉。也可以用别的工具画好再交给它 |

<img src="media/no-model.webp" width="100%" alt="不用大模型画出来的：浅绛的湖边小镇和丹顶鹤，青绿的峰林，工笔的荷花，浅绛的小猫">
<p align="center"><sub>没有用 FLUX，只靠处理器画的。（另用一个 4.6 MB 的小网络找出主体，只下载一次。）</sub></p>

<details>
<summary><b>装成 Claude Code 插件，或手动安装</b></summary>
<br>

```
/plugin marketplace add Yang1703cyn/ink-bloom
/plugin install ink-bloom@ink-bloom
```

```bash
git clone https://github.com/Yang1703cyn/ink-bloom
cp -R ink-bloom/skills/ink-bloom ~/.claude/skills/
```
</details>

不用 Claude 也能跑，先装好 [uv](https://docs.astral.sh/uv/getting-started/installation/)，Python 和依赖它会自己准备：

```bash
uv run skills/ink-bloom/scripts/build.py 照片.jpg -o out \
  --scene "an alpine lake with misty mountains and wooden houses on the right-hand shore" --styles ink,qianjiang --seal 山月
python3 -m http.server -d out 8000      # 打开 http://localhost:8000

# 在电脑和手机尺寸上各验收一遍
npm i -D playwright && npx playwright install chromium
node skills/ink-bloom/scripts/verify.mjs out

# 录成动图，或竖屏视频（电脑上有 Chrome 就用它；没有的话先运行一次 uv run --with playwright playwright install chromium）
uv run skills/ink-bloom/scripts/film.py out -o film.webp
```

`--scene` 用一句英文写清照片里有什么、在哪边，对画的好坏影响最大。印章文字用 `--seal` 换成你的名字，一到四个字。

<br>

## 放进你的网页

```html
<div data-ink-bloom="/ink/" data-touch="pan-y" style="height:80vh"></div>
<script type="module" src="/ink/ink-bloom.js"></script>
```

也可以自己拿笔：

```js
import { createInkBloom } from './ink-bloom.js';

const ink = createInkBloom(el, { src: '/ink/', fit: 'cover', touch: 'pan-y' });
await ink.ready;
ink.stroke([[0.1, 0.3], [0.5, 0.4], [0.9, 0.3]]);   // 在纸上画一笔
ink.on('complete', ({ id }) => {});                 // 印章落下
ink.show('qinglu');                                 // 用墨换到下一幅
const png = await ink.toBlob();                     // 带印章的成品，可保存或分享
```

只写一行 HTML 也能拿到同一个对象：`el.inkBloom.show('ink')`。后来用脚本插进页面的元素也会自动启动。所有参数都能写成属性（`data-finish-at="0.4"`），完整列表见[类型文件](../skills/ink-bloom/template/ink-bloom.d.ts)。

<br>

## 可以放心上线

| | |
|---|---|
| **下载量** | 1280 像素宽的屏幕上，首屏 170 到 700 KB，高分屏 240 KB 到 1.3 MB（加 `tier: 'sm'` 就用小图），下一幅画用到才加载 |
| **帧率** | 在 Apple M5 上稳定 60 帧，手机尺寸加处理器降速 4 倍也一样。设备跟不上时，会自动降两档画质 |
| **静止时** | 纸干了就不再绘制；滚出屏幕，时钟也停。GPU 丢失后恢复，画还在 |
| **减少动态效果** | 没人碰就不动，成画以淡入出现 |
| **没有 WebGL2** | 同样的纸、同样的画，点一下换一幅，也能保存 |
| **键盘** | 按回车作画，再按一次画下一幅 |

原理见 [how-it-works.md](../skills/ink-bloom/references/how-it-works.md)。

<br>

## 致谢

照片来自维基共享资源，CC0 或公有领域，[作者和出处在这里](../examples/photos/CREDITS.md)。画由 Black Forest Labs 的 FLUX.2 klein 4B（Apache-2.0）通过 [mflux](https://github.com/filipstrand/mflux) 在本机画成。特写照片用 [U²-Net](https://github.com/xuebinqin/U-2-Net)（Apache-2.0）找主体。代码为 [MIT](../LICENSE)。请只用你有权使用的照片。
