<img src="docs/icon.png" width="96" alt="">

# SofaReel 沙發放映室

**繁體中文**｜[English](README.en.md)

在 Windows 電腦上選影片、載入字幕，用 Chromecast 或 Google TV 在電視上播放。

![SofaReel 畫面](docs/screenshot.png)

## 特色

- **投影到電視**：支援 Google Cast 裝置；關掉視窗，電視也會繼續播
- **字幕**：SRT、VTT、ASS／SSA 與 MKV 內嵌文字字幕，自動判斷 UTF-8、Big5、GB18030、EUC-KR、Shift_JIS
- **下載字幕**：從 OpenSubtitles 搜尋，或在沒有字幕時自動下載
- **封面與介紹**：依檔名自動比對 TMDB，顯示封面、簡介，投影時也會送到電視
- **多語言聲音**：隨時切換音軌，記住選擇，也能設定偏好的語言
- **雙字幕**：同時顯示兩份字幕，各自微調時間
- **什麼格式都能播**：相容的直接播，MKV 換容器不損畫質，其他即時轉碼並可任意跳轉（自動使用 NVIDIA、Intel、AMD 顯示卡）
- **收藏資料夾**：把常用的影片資料夾加上星號，一鍵開啟
- **歷史紀錄**：記住看到哪裡，可單筆刪除或全部清除；只存在你的電腦
- **中英文介面**：依系統語言自動選擇，也能在「設定」切換
- **資料夾上鎖與兒童模式**：用 PIN 碼鎖住指定的資料夾，或只讓小孩看到你選的資料夾
- **一鍵更新**：有新版時提示，下載後核對雜湊再安裝

## 安裝

1. 到 [Releases](https://github.com/stanleyjbjob/SofaReel/releases/latest) 下載 `SofaReel-Setup.exe` 並執行。
2. 如果出現「Windows 已保護您的電腦」，按「其他資訊」→「仍要執行」。程式目前沒有數位簽章。

需要 64 位元 Windows 10 以上，以及 Chrome 或 Edge。電腦和電視要在同一個區域網路。

## 使用

從左邊選影片（或在檔案總管對影片按右鍵 →「用沙發放映室播放」），確認字幕後按右下角的投影圖示。看過的影片會列在「歷史紀錄」，可以從上次的位置繼續，也可以刪除。關掉視窗程式就會結束；投影中則會留在右下角，直到你結束它。

快速鍵：空白鍵播放／暫停、`←` `→` 跳 10 秒、`G`／`H` 主字幕提前／延後 0.1 秒、`F` 全螢幕、`M` 靜音、`A` 換下一個聲音語言。

### 下載字幕與影片資料

這兩項使用外部服務，需要自己申請免費的 API key，填到左下角的「設定」：

- 字幕：[OpenSubtitles.com](https://www.opensubtitles.com/en/consumers)，免費下載有每日上限
- 封面與介紹：[TMDB](https://www.themoviedb.org/settings/api)

沒有設定也能使用其他所有功能。

### 已知限制

- 不支援圖片字幕（PGS、VobSub）
- HDR 影片需要轉碼時，顏色會偏淡
- 介面目前只有繁體中文

## 隱私與安全

- 影片只在你的區域網路內傳送，不會上傳到任何地方，也沒有使用統計。
- 對外連線：載入 Google 的投影元件、向 GitHub 檢查更新（可關閉）。只有在你填入 API key 後，才會連到 OpenSubtitles（傳送片名與檔案雜湊）和 TMDB（傳送片名）。
- 資料夾上鎖與兒童模式只在 SofaReel 裡有效，不是加密，用檔案總管或其他播放器仍然可以開啟檔案。忘記 PIN 碼時，結束程式並刪除 `%LOCALAPPDATA%\SofaReel\lock.json` 即可重設。
- API key 只存在你的電腦（`%LOCALAPPDATA%\SofaReel\settings.json`，未加密）。
- 選片介面只接受本機連線；區網裝置只能用隨機網址讀取目前投影的影片與字幕。

## 開發

```bash
node server.js   # 需要 Node 18.15 以上，PATH 中要有 ffmpeg 與 ffprobe
npm test
```

執行時沒有 npm 相依套件。

| 檔案 | 內容 |
|---|---|
| `server.js` | HTTP 伺服器、轉檔、供片給電視 |
| `subs.js` | 字幕編碼判斷、解析、合併 |
| `updater.js` | 更新檢查與下載 |
| `library.js` | 設定、字幕下載與影片資料的整合 |
| `opensubs.js`、`tmdb.js` | OpenSubtitles 與 TMDB |
| `naming.js` | 從檔名判斷片名、年份、季集 |
| `net.js`、`jsonfile.js` | 對外連線、設定檔 |
| `public/` | 播放器介面 |
| `installer/` | 右下角圖示程式（C）、NSIS 安裝腳本、建置腳本 |

在 Linux 建置安裝程式：`apt install nsis gcc-mingw-w64-x86-64 unzip`，接著 `npm ci && npm run build`，產出在 `build/`。

### 發布新版

1. 修改 `package.json` 的 `version`，並在 `CHANGELOG.md` 加上同版號的段落（會成為更新說明）。
2. 推到 `main`，到 Actions → Build → Run workflow，勾選「發布成新版本」。推送 `v版本號` 標籤也可以。

## 授權

本專案採 [MIT 授權](LICENSE)。安裝程式另外包含 FFmpeg（GPL v3）、Node.js 與 hls.js，詳見 [installer/licenses/README.txt](installer/licenses/README.txt)。

This product uses the TMDB API but is not endorsed or certified by TMDB.

Chromecast、Google Cast 與 Google TV 是 Google LLC 的商標；本專案與 Google 無關。
