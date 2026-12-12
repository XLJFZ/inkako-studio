# Inkako Studio

努比亚独立墨水屏的静态网页传图客户端。页面通过 Web Bluetooth 连接设备，图片在浏览器本地处理。无需 EXE、后端或图片上传服务。

## 本地运行

Web Bluetooth 需要安全上下文。GitHub Pages 提供 HTTPS。开发时可在本机运行静态服务器，例如：

```powershell
npm ci
npm run build
py -m http.server 8000
```

然后访问 `http://localhost:8000`，并使用支持 Web Bluetooth 的桌面 Chrome 或 Edge。

## 已确认的协议参数

- BLE 服务 UUID `79223401-1a11-21e1-8300-0940a1146603`
- 写入特征 UUID `79223402-1a11-21e1-8300-0940a1146603`
- 通知特征 UUID `79223403-1a11-21e1-8300-0940a1146603`
- V2 图像数据每包 230 字节，使用字节和低 8 位校验
- 独立墨水屏从设备信息响应中识别分辨率，APK 静态分析得到常见配置为 552 × 768、6 色
- 手机壳墨水屏的屏幕信息映射尚未完成实机确认

## 页面功能

- 自动、浅色和深色主题，默认跟随系统外观
- PNG、JPEG、WebP、GIF、BMP、AVIF、HEIC/HEIF、TIFF、HDR、EXR 与 JPEG XL 图片入口
- HDR 转 SDR、色域压缩、抖动和屏幕适配预览
- 使用线性 RGB 误差扩散与 OKLab 感知距离进行有限色板量化，减少 APK 风格降级带来的色差
- 多图队列、逐张预览、批量传输和设备自动轮播设置
- 首页设备区域提供 Web Bluetooth 连接提示，完整的设备按键、App 配对、网页连接和故障排查见 `guide.html`

`heic-to` 按 LGPL-3.0 发布，其许可文本位于 `licenses/heic-to-LGPL-3.0.txt`。其他直接依赖的许可为 MIT。

## 实机验证状态

客户端和 V2 分包器按 APK 反编译结果实现。尚未通过真实设备验证网页端写入长度、型号色彩编码、设备端缺包重传、轮播行为和刷新完成状态。浏览器没有 Android 应用的 MTU 协商接口，设备可能拒绝网页发送的较长 GATT 包。

发送前请先连接设备并确认图片预览。页面不会自动扫描、连接或发送。

