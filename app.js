import * as protocol from './protocol.js';

(() => {
  const palettes = {
    E64: { product: '努比亚独立墨水屏', colors: ['#000000', '#ffffff', '#dcbc00', '#dc1e14', '#003ca0', '#00a03c'], colorCount: 6, screenInfo: 10, width: 552, height: 768, deviceIndexes: [0, 1, 2, 3, 5, 6] },
    E368: { product: '努比亚手机壳墨水屏', colors: ['#000000', '#ffffff', '#ffff00', '#ff0000'], colorCount: 4, screenInfo: 0, width: 0, height: 0, deviceIndexes: [0, 1, 2, 3] }
  };
  const knownScreenSizes = { 1:[200,200], 2:[200,200], 3:[168,384], 4:[200,300], 5:[528,768], 6:[192,176], 7:[124,250], 8:[428,428], 9:[428,428], 10:[552,768], 11:[528,792] };
  const carouselValues = [[2,88],[7,8],[14,16],[28,32],[84,96],[168,192]];
  const el = (id) => document.getElementById(id);
  const canvas = el('preview');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const miniCanvas = el('mini-preview');
  const miniContext = miniCanvas.getContext('2d');
  let sourceImage = null;
  let processedBytes = null;
  let bluetoothDevice = null;
  let writeCharacteristic = null;
  let notifyCharacteristic = null;
  let transferBusy = false;
  let deviceInfoReady = false;
  let toastTimer;
  const colorScheme = window.matchMedia('(prefers-color-scheme: dark)');
  let selectedTheme = localStorage.getItem('inkako-theme') || 'auto';
  let loadedFile = null;
  let imageQueue = [];
  let activeQueueIndex = -1;
  let queuedImages = [];

  function applyTheme() {
    const useDark = selectedTheme === 'dark' || (selectedTheme === 'auto' && colorScheme.matches);
    document.documentElement.dataset.theme = useDark ? 'dark' : 'light';
    document.querySelector('meta[name="theme-color"]').content = useDark ? '#171a1c' : '#f2f3f3';
    document.querySelectorAll('[data-theme-choice]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.themeChoice === selectedTheme));
    });
  }

  document.querySelectorAll('[data-theme-choice]').forEach((button) => {
    button.addEventListener('click', () => {
      selectedTheme = button.dataset.themeChoice;
      localStorage.setItem('inkako-theme', selectedTheme);
      applyTheme();
    });
  });
  colorScheme.addEventListener('change', () => {
    if (selectedTheme === 'auto') applyTheme();
  });
  applyTheme();

  function addLog(message, state = '完成', error = false) {
    const list = el('log-list');
    list.querySelector('.empty-log')?.remove();
    const row = document.createElement('div');
    row.className = `log-entry${error ? ' error' : ''}`;
    const time = document.createElement('time');
    time.textContent = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    const text = document.createElement('span');
    text.className = 'log-message';
    text.textContent = message;
    const status = document.createElement('span');
    status.className = 'log-state';
    status.textContent = state;
    row.append(time, text, status);
    list.prepend(row);
  }

  function notify(message) {
    const toast = el('toast');
    toast.textContent = message;
    toast.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('visible'), 2600);
  }

  function currentProfile() {
    const selected = el('device-model').value;
    return palettes[selected] || palettes.E64;
  }

  function srgbToLinear(value) {
    const normalized = value / 255;
    return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  }

  function linearToSrgb(value) {
    const clamped = Math.max(0, Math.min(1, value));
    return clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * clamped ** (1 / 2.4) - 0.055;
  }

  function linearRgbToOklab(red, green, blue) {
    const l = Math.cbrt(0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue);
    const m = Math.cbrt(0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue);
    const s = Math.cbrt(0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
    ];
  }

  function rgbToOklab(r, g, b) {
    return linearRgbToOklab(srgbToLinear(r), srgbToLinear(g), srgbToLinear(b));
  }

  function oklabToLinearRgb(lightness, a, b) {
    const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
    ].map((channel) => Math.max(0, Math.min(1, channel)));
  }

  function oklabToRgb(lightness, a, b) {
    return oklabToLinearRgb(lightness, a, b).map((channel) => Math.round(linearToSrgb(channel) * 255));
  }

  function paletteLab(colors) {
    return colors.map((hex) => rgbToOklab(...[1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16))));
  }

  function nearestColor(linearRgb, palette, maxChroma, gamutCompression) {
    const lab = linearRgbToOklab(...linearRgb);
    const chroma = Math.hypot(lab[1], lab[2]);
    if (gamutCompression && chroma > maxChroma) {
      const scale = 0.72 + 0.28 * (maxChroma / chroma);
      lab[1] *= scale;
      lab[2] *= scale;
    }
    const mappedLinearRgb = gamutCompression ? oklabToLinearRgb(...lab) : linearRgb;
    let index = 0;
    let best = Number.POSITIVE_INFINITY;
    palette.forEach((color, currentIndex) => {
      const lightnessDistance = (lab[0] - color[0]) ** 2;
      const chromaDistance = (lab[1] - color[1]) ** 2 + (lab[2] - color[2]) ** 2;
      const distance = lightnessDistance * 1.15 + chromaDistance;
      if (distance < best) { best = distance; index = currentIndex; }
    });
    return { index, mappedLinearRgb };
  }

  function processImage(imageToProcess = sourceImage) {
    if (!imageToProcess) return;
    const profile = currentProfile();
    if (!profile.width || !profile.height) return;
    canvas.width = profile.width;
    canvas.height = profile.height;
    context.fillStyle = profile.colors[0];
    context.fillRect(0, 0, canvas.width, canvas.height);
    const fit = el('fit-mode').value;
    const scale = fit === 'cover' ? Math.max(profile.width / imageToProcess.width, profile.height / imageToProcess.height) : Math.min(profile.width / imageToProcess.width, profile.height / imageToProcess.height);
    const drawWidth = Math.round(imageToProcess.width * scale);
    const drawHeight = Math.round(imageToProcess.height * scale);
    const work = document.createElement('canvas');
    work.width = profile.width;
    work.height = profile.height;
    const workContext = work.getContext('2d', { willReadFrequently: true });
    workContext.fillStyle = '#f2efe5';
    workContext.fillRect(0, 0, work.width, work.height);
    workContext.drawImage(imageToProcess, Math.round((profile.width - drawWidth) / 2), Math.round((profile.height - drawHeight) / 2), drawWidth, drawHeight);
    const image = workContext.getImageData(0, 0, profile.width, profile.height);
    const data = image.data;
    const colors = profile.colors;
    const palette = paletteLab(colors);
    const paletteLinear = colors.map((hex) => [1, 3, 5].map((offset) => srgbToLinear(parseInt(hex.slice(offset, offset + 2), 16))));
    const maxChroma = Math.max(...palette.map((color) => Math.hypot(color[1], color[2])));
    const gamutCompression = el('gamut-toggle').checked;
    const indexes = new Uint8Array(profile.width * profile.height);
    const diffuse = el('dither-toggle').checked;
    const workingLinear = new Float32Array(profile.width * profile.height * 3);
    for (let pixel = 0; pixel < data.length; pixel += 4) {
      workingLinear[(pixel / 4) * 3] = srgbToLinear(data[pixel]);
      workingLinear[(pixel / 4) * 3 + 1] = srgbToLinear(data[pixel + 1]);
      workingLinear[(pixel / 4) * 3 + 2] = srgbToLinear(data[pixel + 2]);
    }
    for (let y = 0; y < profile.height; y += 1) {
      const reverse = diffuse && (y & 1) === 1;
      for (let step = 0; step < profile.width; step += 1) {
        const x = reverse ? profile.width - 1 - step : step;
        const pixel = (y * profile.width + x) * 4;
        const linearPixel = (y * profile.width + x) * 3;
        const quantized = nearestColor([
          workingLinear[linearPixel],
          workingLinear[linearPixel + 1],
          workingLinear[linearPixel + 2]
        ], palette, maxChroma, gamutCompression);
        const index = quantized.index;
        indexes[y * profile.width + x] = profile.deviceIndexes[index];
        const color = colors[index];
        const mapped = quantized.mappedLinearRgb;
        data[pixel] = parseInt(color.slice(1, 3), 16);
        data[pixel + 1] = parseInt(color.slice(3, 5), 16);
        data[pixel + 2] = parseInt(color.slice(5, 7), 16);
        if (diffuse) {
          const target = paletteLinear[index];
          const er = mapped[0] - target[0]; const eg = mapped[1] - target[1]; const eb = mapped[2] - target[2];
          const direction = reverse ? -1 : 1;
          [[1, 0, 7], [-1, 1, 3], [0, 1, 5], [1, 1, 1]].forEach(([dx, dy, weight]) => {
            const nx = x + dx * direction;
            const ny = y + dy;
            if (nx < 0 || nx >= profile.width || ny >= profile.height) return;
            const targetPixel = (ny * profile.width + nx) * 3;
            workingLinear[targetPixel] = Math.max(0, Math.min(1, workingLinear[targetPixel] + er * weight / 16));
            workingLinear[targetPixel + 1] = Math.max(0, Math.min(1, workingLinear[targetPixel + 1] + eg * weight / 16));
            workingLinear[targetPixel + 2] = Math.max(0, Math.min(1, workingLinear[targetPixel + 2] + eb * weight / 16));
          });
        }
        data[pixel + 3] = 255;
      }
    }
    context.putImageData(image, 0, 0);
    miniContext.clearRect(0, 0, miniCanvas.width, miniCanvas.height);
    miniContext.drawImage(canvas, 0, 0, miniCanvas.width, miniCanvas.height);
    if (profile.colorCount === 6) {
      processedBytes = new Uint8Array(Math.ceil(indexes.length / 2));
      indexes.forEach((value, index) => { processedBytes[index >> 1] |= (index & 1) ? value : value << 4; });
    } else {
      processedBytes = new Uint8Array(Math.ceil(indexes.length / 4));
      indexes.forEach((value, index) => { processedBytes[index >> 2] |= value << (6 - (index & 3) * 2); });
    }
    el('preview-wrap').hidden = false;
    el('dropzone').hidden = true;
    el('clear-image').disabled = false;
    el('image-meta').textContent = `${profile.width} × ${profile.height} px · ${profile.product}`;
    el('payload-meta').textContent = formatBytes(processedBytes.length);
    el('send-button').disabled = !writeCharacteristic || !deviceInfoReady || transferBusy;
    el('swatches').replaceChildren(...colors.map((color) => { const swatch = document.createElement('span'); swatch.className = 'swatch'; swatch.style.backgroundColor = color; swatch.title = color; return swatch; }));
    el('palette-name').textContent = profile.colorCount === 6 ? '六色' : '四色';
  }

  function formatBytes(bytes) {
    return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
  }

  async function decodeHdrFile(file, extension) {
    const hdrify = await import('hdrify');
    const bytes = new Uint8Array(await file.arrayBuffer());
    let hdrImage;
    try {
      if (extension === 'exr') hdrImage = hdrify.readExr(bytes);
      else if (extension === 'hdr' || extension === 'rgbe') hdrImage = hdrify.readHdr(bytes);
      else if (extension === 'jxl') hdrImage = hdrify.readJxl(bytes);
      else if (extension === 'jpg' || extension === 'jpeg') hdrImage = hdrify.readJpegGainMap(bytes);
    } catch (error) {
      if (extension !== 'jpg' && extension !== 'jpeg') throw error;
      return null;
    }
    if (!hdrImage) return null;
    const toneMapping = el('hdr-mode').value === 'auto' ? 'agx' : el('hdr-mode').value;
    const rgb = hdrify.applyToneMapping(hdrImage.data, hdrImage.width, hdrImage.height, {
      toneMapping,
      metadata: hdrImage.metadata
    });
    const rgba = new Uint8ClampedArray(hdrImage.width * hdrImage.height * 4);
    for (let source = 0, target = 0; source < rgb.length; source += 3, target += 4) {
      rgba[target] = rgb[source];
      rgba[target + 1] = rgb[source + 1];
      rgba[target + 2] = rgb[source + 2];
      rgba[target + 3] = 255;
    }
    return createImageBitmap(new ImageData(rgba, hdrImage.width, hdrImage.height));
  }

  async function decodeTiffFile(file) {
    const UTIF = await import('utif');
    const buffer = await file.arrayBuffer();
    const directories = UTIF.default.decode(buffer);
    if (!directories.length) throw new Error('TIFF 文件中没有可读取的图像');
    UTIF.default.decodeImage(buffer, directories[0]);
    const rgba = UTIF.default.toRGBA8(directories[0]);
    const pixels = new ImageData(new Uint8ClampedArray(rgba), directories[0].width, directories[0].height);
    return createImageBitmap(pixels);
  }

  async function decodeHeifFile(file) {
    const { heicTo } = await import('heic-to');
    return heicTo({ blob: file, type: 'bitmap' });
  }

  function renderQueue() {
    const list = el('queue-list');
    el('queue-summary').textContent = imageQueue.length ? `${imageQueue.length} 张图片` : '轮播列表为空';
    list.replaceChildren(...imageQueue.map((item, index) => {
      const row = document.createElement('div');
      row.className = `queue-item${index === activeQueueIndex ? ' active' : ''}`;
      const select = document.createElement('button');
      select.className = 'queue-select';
      select.type = 'button';
      select.textContent = `${String(index + 1).padStart(2, '0')}  ${item.file.name}`;
      select.title = item.file.name;
      select.disabled = transferBusy;
      select.addEventListener('click', () => {
        activeQueueIndex = index;
        sourceImage = item.image;
        loadedFile = item.file;
        renderQueue();
        processImage();
      });
      const remove = document.createElement('button');
      remove.className = 'queue-remove';
      remove.type = 'button';
      remove.textContent = '移除';
      remove.setAttribute('aria-label', `移除 ${item.file.name}`);
      remove.disabled = transferBusy;
      remove.addEventListener('click', () => {
        item.image.close?.();
        imageQueue.splice(index, 1);
        if (activeQueueIndex === index) activeQueueIndex = Math.min(index, imageQueue.length - 1);
        else if (activeQueueIndex > index) activeQueueIndex -= 1;
        sourceImage = activeQueueIndex >= 0 ? imageQueue[activeQueueIndex].image : null;
        loadedFile = activeQueueIndex >= 0 ? imageQueue[activeQueueIndex].file : null;
        processedBytes = null;
        renderQueue();
        if (sourceImage) processImage();
        else {
          el('preview-wrap').hidden = true;
          el('dropzone').hidden = false;
          el('send-button').disabled = true;
        }
      });
      row.append(select, remove);
      return row;
    }));
    el('send-button').querySelector('span').textContent = imageQueue.length > 1 ? `发送 ${imageQueue.length} 张图片` : '发送到墨水屏';
    el('carousel-enabled').disabled = !writeCharacteristic || !deviceInfoReady || imageQueue.length < 2;
    el('carousel-interval').disabled = !writeCharacteristic || !deviceInfoReady || imageQueue.length < 2 || !el('carousel-enabled').checked;
    el('carousel-save').disabled = !writeCharacteristic || !deviceInfoReady || imageQueue.length < 2;
  }

  async function loadFile(file, replaceActive = false) {
    if (!file || transferBusy) return;
    const extension = file.name.split('.').pop().toLowerCase();
    const supported = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'heic', 'heif', 'tif', 'tiff', 'hdr', 'rgbe', 'exr', 'jxl'];
    if (!supported.includes(extension)) { notify('请选择支持的图片格式'); return; }
    try {
      let image;
      if (['exr', 'hdr', 'rgbe', 'jxl', 'jpg', 'jpeg'].includes(extension)) image = await decodeHdrFile(file, extension);
      if (!image && ['tif', 'tiff'].includes(extension)) image = await decodeTiffFile(file);
      if (!image && ['heic', 'heif'].includes(extension)) image = await decodeHeifFile(file);
      if (!image) image = await createImageBitmap(file);
      if (replaceActive && activeQueueIndex >= 0) {
        imageQueue[activeQueueIndex].image.close?.();
        imageQueue[activeQueueIndex] = { file, image };
      } else {
        imageQueue.push({ file, image });
        activeQueueIndex = imageQueue.length - 1;
      }
      sourceImage = image;
      loadedFile = file;
      renderQueue();
      processImage();
      addLog(`已载入图片：${file.name}`, '本机');
    } catch (error) {
      notify(`图片无法读取：${error.message}`);
      addLog(`图片解码失败：${file.name}`, '失败', true);
    }
  }

  function setConnected(device) {
    bluetoothDevice = device;
    const connected = Boolean(device?.gatt?.connected);
    el('connection-label').textContent = connected ? '蓝牙已连接' : '尚未连接';
    el('device-name').textContent = connected ? (device.name || '墨水屏设备') : '等待设备';
    el('device-dot').classList.toggle('connected', connected);
    el('connect-button').querySelector('span').textContent = connected ? '断开设备' : '扫描并连接';
    if (!connected) {
      writeCharacteristic = null;
      notifyCharacteristic = null;
      deviceInfoReady = false;
      el('resolution-value').textContent = '连接后读取设备信息';
      el('carousel-enabled').disabled = true;
      el('carousel-interval').disabled = true;
      el('carousel-save').disabled = true;
    }
    el('send-button').disabled = !connected || !deviceInfoReady || !processedBytes || transferBusy;
  }

  async function connectDevice() {
    if (bluetoothDevice?.gatt?.connected) { bluetoothDevice.gatt.disconnect(); setConnected(bluetoothDevice); return; }
    if (!navigator.bluetooth) { notify('此浏览器不支持 Web Bluetooth，请使用桌面版 Chrome 或 Edge'); return; }
    try {
      addLog('正在请求蓝牙设备', '等待选择');
      bluetoothDevice = await navigator.bluetooth.requestDevice({ filters: [{ services: [protocol.SERVICE_UUID] }], optionalServices: [protocol.SERVICE_UUID], optionalManufacturerData: [0x1802] });
      bluetoothDevice.addEventListener('gattserverdisconnected', () => { setConnected(bluetoothDevice); addLog('设备已断开', '断开'); });
      const server = await bluetoothDevice.gatt.connect();
      const service = await server.getPrimaryService(protocol.SERVICE_UUID);
      writeCharacteristic = await service.getCharacteristic(protocol.WRITE_UUID);
      notifyCharacteristic = await service.getCharacteristic(protocol.NOTIFY_UUID);
      await notifyCharacteristic.startNotifications();
      notifyCharacteristic.addEventListener('characteristicvaluechanged', onNotification);
      setConnected(bluetoothDevice);
      await write(protocol.deviceInfoCommand());
      addLog(`已连接 ${bluetoothDevice.name || '墨水屏设备'}`, '已连接');
      notify('设备已连接');
    } catch (error) {
      setConnected(null);
      if (error.name !== 'NotFoundError') { addLog(`连接失败：${error.message}`, '失败', true); notify(`连接失败：${error.message}`); }
    }
  }

  function onNotification(event) {
    const bytes = new Uint8Array(event.target.value.buffer, event.target.value.byteOffset, event.target.value.byteLength);
    if (bytes[0] === 0x6b && bytes[1] === 0x01 && bytes[2] === 0x08) {
      addLog('设备已就绪，可以开始发送', '就绪');
    }
    if (transferBusy && bytes[0] === 0x6b && bytes[1] === 0x01 && bytes[2] === 0x01) {
      el('transfer-label').textContent = '设备刷新中';
    }
    if (bytes.length >= 5 && bytes[0] === 0x6b && bytes[1] === 0x15) {
      const screenInfo = bytes[4];
      const dimensions = knownScreenSizes[screenInfo];
      const colorCount = bytes[3];
      const deviceName = (bluetoothDevice?.name || '').toUpperCase();
      const key = colorCount === 4 || deviceName.startsWith('E368')
        ? 'E368'
        : colorCount === 6 || deviceName.startsWith('E64') || screenInfo === 10
          ? 'E64'
          : null;
      if (key) {
        el('device-model').value = key;
        const profile = palettes[key];
        profile.screenInfo = screenInfo;
        if (dimensions) [profile.width, profile.height] = dimensions;
        profile.colorCount = key === 'E368' ? 4 : 6;
        deviceInfoReady = Boolean(dimensions && colorCount === profile.colorCount);
        el('resolution-value').textContent = dimensions ? `${dimensions[0]} × ${dimensions[1]}` : '设备未报告尺寸';
        el('support-note').textContent = deviceInfoReady ? '分辨率和颜色数量已通过蓝牙设备信息读取。' : '设备屏幕参数不完整或颜色数不匹配，暂时不能发送。';
        processImage();
        renderQueue();
      } else {
        deviceInfoReady = false;
        el('resolution-value').textContent = '未识别的屏幕类型';
        el('support-note').textContent = `设备响应的屏幕类型 ${screenInfo} 尚无对应配置。`;
      }
      el('send-button').disabled = !deviceInfoReady || !processedBytes || transferBusy;
      el('carousel-enabled').disabled = !deviceInfoReady || imageQueue.length < 2;
      el('carousel-interval').disabled = !deviceInfoReady || imageQueue.length < 2 || !el('carousel-enabled').checked;
      el('carousel-save').disabled = !deviceInfoReady || imageQueue.length < 2;
      addLog(`已读取屏幕信息：${dimensions ? `${dimensions[0]} × ${dimensions[1]} px` : `屏幕类型 ${screenInfo}`}，${bytes[3] || '?'} 色`, deviceInfoReady ? '设备响应' : '参数不匹配', !deviceInfoReady);
    }
  }

  async function write(bytes) {
    if (writeCharacteristic.writeValueWithResponse) await writeCharacteristic.writeValueWithResponse(bytes);
    else await writeCharacteristic.writeValue(bytes);
  }

  async function sendImage() {
    if (!writeCharacteristic || !processedBytes || transferBusy) return;
    if (!deviceInfoReady) {
      notify('还没有读取到可用的设备分辨率和颜色配置');
      return;
    }
    const profile = currentProfile();
    transferBusy = true;
    el('progress-block').hidden = false;
    el('send-button').disabled = true;
    el('connect-button').disabled = true;
    el('clear-image').disabled = true;
    ['image-input', 'queue-input', 'device-model', 'fit-mode', 'dither-toggle', 'hdr-mode', 'gamut-toggle', 'carousel-enabled', 'carousel-interval', 'carousel-save'].forEach((id) => { el(id).disabled = true; });
    renderQueue();
    el('transfer-label').textContent = '正在发送图像数据';
    addLog(`开始发送 ${profile.product} 图片队列，共 ${imageQueue.length} 张`, '发送中');
    try {
      for (let imageIndex = 0; imageIndex < imageQueue.length; imageIndex += 1) {
        activeQueueIndex = imageIndex;
        sourceImage = imageQueue[imageIndex].image;
        loadedFile = imageQueue[imageIndex].file;
        renderQueue();
        processImage();
        const chunks = protocol.chunkImage(processedBytes, imageIndex + 1);
        await write(chunks.header);
        for (let packetIndex = 0; packetIndex < chunks.packets.length; packetIndex += 1) {
          await write(chunks.packets[packetIndex]);
          const progress = Math.round(((imageIndex + (packetIndex + 1) / chunks.packets.length) / imageQueue.length) * 100);
          el('transfer-progress').value = progress;
          el('progress-value').textContent = `${progress}%`;
        }
        await write(protocol.endCommand(profile.colorCount, profile.screenInfo, imageIndex + 1));
      }
      el('transfer-label').textContent = '已写入设备图片队列';
      addLog(`${imageQueue.length} 张图片已写入设备`, '已发送');
      notify('图片已写入设备');
      if (imageQueue.length > 1 && el('carousel-enabled').checked) await saveCarousel();
    } catch (error) {
      addLog(`传输中断：${error.message}`, '失败', true);
      notify(`传输失败：${error.message}`);
    } finally {
      transferBusy = false;
      el('connect-button').disabled = false;
      el('clear-image').disabled = imageQueue.length === 0;
      ['image-input', 'queue-input', 'device-model', 'fit-mode', 'dither-toggle', 'hdr-mode', 'gamut-toggle'].forEach((id) => { el(id).disabled = false; });
      renderQueue();
      el('send-button').disabled = !writeCharacteristic || !deviceInfoReady || !processedBytes;
      el('transfer-label').textContent = '传输结束';
    }
  }

  function chooseModel() {
    const key = el('device-model').value;
    if (key === 'auto') {
      el('resolution-value').textContent = writeCharacteristic ? '等待设备信息' : '连接后读取设备信息';
      el('send-button').disabled = !writeCharacteristic || !deviceInfoReady || !processedBytes || transferBusy;
      return;
    }
    const profile = palettes[key];
    el('resolution-value').textContent = profile.width ? `${profile.width} × ${profile.height}` : '连接后读取设备信息';
    el('support-note').textContent = '连接后会读取设备信息并更新分辨率。';
    el('send-button').disabled = !writeCharacteristic || !deviceInfoReady || !processedBytes || transferBusy;
    if (sourceImage && profile.width) processImage();
  }

  async function saveCarousel() {
    if (!writeCharacteristic || !imageQueue.length) return;
    const enabled = el('carousel-enabled').checked;
    const [first, second] = enabled ? carouselValues[Number(el('carousel-interval').value)] : [255, 255];
    try {
      await write(protocol.carouselCommand(first, second));
      addLog(enabled ? `已设置设备自动轮播，间隔 ${el('carousel-interval').selectedOptions[0].textContent}` : '已关闭设备自动轮播', '已保存');
      notify(enabled ? '自动轮播设置已发送' : '自动轮播已关闭');
    } catch (error) {
      addLog(`轮播设置失败：${error.message}`, '失败', true);
      notify(`轮播设置失败：${error.message}`);
    }
  }

  el('image-input').addEventListener('change', (event) => loadFile(event.target.files[0]));
  el('queue-input').addEventListener('change', async (event) => {
    for (const file of event.target.files) await loadFile(file);
    event.target.value = '';
  });
  el('dropzone').addEventListener('dragover', (event) => { event.preventDefault(); el('dropzone').classList.add('dragover'); });
  el('dropzone').addEventListener('dragleave', () => el('dropzone').classList.remove('dragover'));
  el('dropzone').addEventListener('drop', (event) => { event.preventDefault(); el('dropzone').classList.remove('dragover'); loadFile(event.dataTransfer.files[0]); });
  el('clear-image').addEventListener('click', () => { imageQueue.forEach((item) => item.image.close?.()); imageQueue = []; activeQueueIndex = -1; sourceImage = null; loadedFile = null; processedBytes = null; el('image-input').value = ''; el('queue-input').value = ''; el('preview-wrap').hidden = true; el('dropzone').hidden = false; el('clear-image').disabled = true; el('send-button').disabled = true; renderQueue(); });
  el('fit-mode').addEventListener('change', processImage);
  el('dither-toggle').addEventListener('change', processImage);
  el('gamut-toggle').addEventListener('change', processImage);
  el('hdr-mode').addEventListener('change', () => { if (loadedFile) loadFile(loadedFile, true); });
  el('device-model').addEventListener('change', chooseModel);
  el('carousel-enabled').addEventListener('change', () => { el('carousel-interval').disabled = !el('carousel-enabled').checked; });
  el('carousel-save').addEventListener('click', saveCarousel);
  el('connect-button').addEventListener('click', connectDevice);
  el('send-button').addEventListener('click', sendImage);
  el('clear-log').addEventListener('click', () => { el('log-list').innerHTML = '<div class="empty-log">载入图片或连接设备后，状态会显示在这里。</div>'; });
  el('swatches').replaceChildren(...palettes.E64.colors.map((color) => { const swatch = document.createElement('span'); swatch.className = 'swatch'; swatch.style.backgroundColor = color; return swatch; }));
  chooseModel();
  renderQueue();
})();

