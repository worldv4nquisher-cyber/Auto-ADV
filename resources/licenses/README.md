# 界面用到的第三方素材

「流光」界面（ARCHITECTURE.md 第 22 节）打包进应用的字体、图标，以及借用的动效参数。每一项的完整授权文本在这个文件夹里，安装包里放在 `resources/licenses/`。

| 名称 | 用在哪里 | 授权 | 来源 | 授权全文 |
|---|---|---|---|---|
| Lucide（lucide-react） | 界面上的图标 | ISC（其中一部分图标来自 Feather，MIT） | https://lucide.dev | [lucide-ISC.txt](./lucide-ISC.txt) |
| Geist | 界面的西文字体 | SIL Open Font License 1.1 | https://github.com/vercel/geist-font | [geist-OFL-1.1.txt](./geist-OFL-1.1.txt) |
| Noto Serif SC（思源宋体） | 故事正文、标题、名字牌 | SIL Open Font License 1.1 | https://github.com/notofonts/noto-cjk | [noto-serif-sc-OFL-1.1.txt](./noto-serif-sc-OFL-1.1.txt) |
| ui-moments（作者：观默） | 按下和松开的动效曲线、指示条的阻尼弹簧、滑块的橡皮筋回弹（参数改写，代码是自己写的） | MIT | https://github.com/guanmo-ai/ui-moments | [ui-moments-MIT.txt](./ui-moments-MIT.txt) |

两个字体由 Fontsource 打包（`@fontsource-variable/geist`、`@fontsource-variable/noto-serif-sc`），按字符分片，用到才加载，不联网。
