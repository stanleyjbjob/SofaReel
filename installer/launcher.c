// 沙發放映室啟動器：右下角圖示、啟動提示、單一執行個體；背後執行 SofaReelServer.exe（Node）
// 與伺服器用 stdin / stdout 逐行溝通：
//   伺服器 → 這裡：READY <port>、PAGES <n>、TV <0|1>、KEEP、RESTART、LANG <代碼>、UPDATE <安裝檔>、REVEAL <檔案>、EXPLORE <資料夾>
//   這裡 → 伺服器：file <路徑>、quit、restart、update-started、update-cancelled；stdin 關閉也代表結束
#ifndef UNICODE
#define UNICODE
#endif
#include <windows.h>
#include <shellapi.h>
#include <shlobj.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// 中文介面用中文，其他用英文。伺服器會送來使用者選的語言，並記在登錄檔供下次啟動使用
static BOOL en;
#define T(zh, eng) (en ? L##eng : L##zh)
#define APP T("沙發放映室", "SofaReel")
#define REGKEY L"Software\\SofaReel"
#define CLS L"SofaReelTray"
enum { WM_TRAY = WM_APP + 1, WM_LINE, WM_CHILD, WM_UPDATED };
enum { ID_OPEN = 1, ID_RESTART, ID_QUIT };
enum { T_SPLASH = 1, T_REOPEN, T_QUIT };

static HWND wnd, splash;
static HANDLE child, childIn, job;
static HICON icon;
static NOTIFYICONDATAW nid;
static UINT taskbarCreated;
static int port, pages, tv, gen;
static BOOL quitting, restarting;
static wchar_t pending[32768];

static void load_language(void) {
  wchar_t v[16];
  DWORD n = sizeof v;
  if (!RegGetValueW(HKEY_CURRENT_USER, REGKEY, L"Lang", RRF_RT_REG_SZ, NULL, v, &n)) en = !wcsncmp(v, L"en", 2);
  else en = PRIMARYLANGID(GetUserDefaultUILanguage()) != LANG_CHINESE;
}
static void set_language(BOOL english) {
  const wchar_t *v = english ? L"en" : L"zh-TW";
  en = english;
  RegSetKeyValueW(HKEY_CURRENT_USER, REGKEY, L"Lang", REG_SZ, v, (DWORD)(wcslen(v) + 1) * 2);
}

static void send_line(const char *s) {
  DWORD n;
  if (childIn) WriteFile(childIn, s, (DWORD)strlen(s), &n, NULL);
}

static void send_file(const wchar_t *path) {
  static char u8[100000];
  strcpy(u8, "file ");
  int n = WideCharToMultiByte(CP_UTF8, 0, path, -1, u8 + 5, sizeof u8 - 8, NULL, NULL);
  if (n > 0) { strcat(u8, "\n"); send_line(u8); }
}

static void tip(void) {
  nid.uFlags = NIF_ICON | NIF_MESSAGE | NIF_TIP;
  wcscpy(nid.szTip, !port ? T("沙發放映室（啟動中）", "SofaReel (starting)") : tv ? T("沙發放映室（正在投影到電視）", "SofaReel (casting to TV)") : T("沙發放映室（執行中）", "SofaReel (running)"));
  if (!Shell_NotifyIconW(NIM_MODIFY, &nid)) Shell_NotifyIconW(NIM_ADD, &nid);
}

static void balloon(const wchar_t *title, const wchar_t *text) {
  nid.uFlags = NIF_INFO;
  nid.dwInfoFlags = NIIF_USER;
  nid.hBalloonIcon = icon;
  lstrcpynW(nid.szInfoTitle, title, 64);
  lstrcpynW(nid.szInfo, text, 256);
  Shell_NotifyIconW(NIM_MODIFY, &nid);
}

static LRESULT CALLBACK splash_proc(HWND h, UINT m, WPARAM w, LPARAM l) {
  if (m == WM_PAINT) {
    PAINTSTRUCT ps;
    HDC dc = BeginPaint(h, &ps);
    RECT r;
    GetClientRect(h, &r);
    int dpi = GetDeviceCaps(dc, LOGPIXELSX), u = dpi / 8; // u = 12px @96dpi
    DrawIconEx(dc, u * 2, (r.bottom - u * 4) / 2, icon, u * 4, u * 4, 0, NULL, DI_NORMAL);
    SetBkMode(dc, TRANSPARENT);
    HFONT big = CreateFontW(-MulDiv(15, dpi, 72), 0, 0, 0, FW_BOLD, 0, 0, 0, DEFAULT_CHARSET, 0, 0, CLEARTYPE_QUALITY, 0, L"Microsoft JhengHei UI");
    HFONT small_ = CreateFontW(-MulDiv(10, dpi, 72), 0, 0, 0, FW_NORMAL, 0, 0, 0, DEFAULT_CHARSET, 0, 0, CLEARTYPE_QUALITY, 0, L"Microsoft JhengHei UI");
    RECT a = { u * 7 + u / 2, u * 2, r.right, u * 5 }, b = { a.left, u * 5, r.right, u * 8 };
    HGDIOBJ old = SelectObject(dc, big);
    SetTextColor(dc, RGB(233, 238, 236));
    DrawTextW(dc, restarting ? T("正在重新啟動…", "Restarting…") : T("正在啟動沙發放映室…", "Starting SofaReel…"), -1, &a, DT_LEFT | DT_VCENTER | DT_SINGLELINE);
    SelectObject(dc, small_);
    SetTextColor(dc, RGB(155, 171, 173));
    DrawTextW(dc, T("播放器會在瀏覽器視窗中開啟", "It will open in a browser window"), -1, &b, DT_LEFT | DT_TOP | DT_SINGLELINE);
    SelectObject(dc, old);
    DeleteObject(big);
    DeleteObject(small_);
    EndPaint(h, &ps);
    return 0;
  }
  return DefWindowProcW(h, m, w, l);
}

static void show_splash(void) {
  HDC dc = GetDC(NULL);
  int u = GetDeviceCaps(dc, LOGPIXELSX) / 8, w = u * 30, h = u * 9;
  ReleaseDC(NULL, dc);
  if (splash) DestroyWindow(splash);
  splash = CreateWindowExW(WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, L"SofaReelSplash", APP, WS_POPUP,
    (GetSystemMetrics(SM_CXSCREEN) - w) / 2, (GetSystemMetrics(SM_CYSCREEN) - h) / 2, w, h, NULL, NULL, GetModuleHandleW(NULL), NULL);
  ShowWindow(splash, SW_SHOWNOACTIVATE);
  UpdateWindow(splash);
  SetTimer(wnd, T_SPLASH, 15000, NULL);
}
static void hide_splash(void) {
  if (splash) { DestroyWindow(splash); splash = NULL; }
  KillTimer(wnd, T_SPLASH);
}

// 找出已經開著的播放器瀏覽器視窗
static BOOL CALLBACK find_page(HWND h, LPARAM out) {
  wchar_t cls[64], title[512];
  if (!IsWindowVisible(h) || !GetClassNameW(h, cls, 64) || wcscmp(cls, L"Chrome_WidgetWin_1")) return TRUE;
  if (GetWindowTextW(h, title, 512) && wcsstr(title, L"SofaReel")) { *(HWND *)out = h; return FALSE; }
  return TRUE;
}
static BOOL focus_page(void) {
  HWND h = NULL;
  EnumWindows(find_page, (LPARAM)&h);
  if (!h) return FALSE;
  if (IsIconic(h)) ShowWindow(h, SW_RESTORE);
  SetForegroundWindow(h);
  return TRUE;
}

static BOOL run_browser(const wchar_t *exe, const wchar_t *args) {
  SHELLEXECUTEINFOW s = { sizeof s };
  s.fMask = SEE_MASK_FLAG_NO_UI;
  s.lpFile = exe;
  s.lpParameters = args;
  s.nShow = SW_SHOWNORMAL;
  return ShellExecuteExW(&s);
}
static void new_page(void) {
  wchar_t url[64], args[96];
  if (!port) return;
  swprintf(url, 64, L"http://localhost:%d/", port);
  swprintf(args, 96, L"--new-window %ls", url);
  // 投影需要 Chrome 或 Edge
  if (!run_browser(L"chrome.exe", args) && !run_browser(L"msedge.exe", args)) run_browser(url, NULL);
}
static void open_page(void) {
  if (!port) return; // 還在啟動，READY 時會開
  if (focus_page()) SetTimer(wnd, T_REOPEN, 5000, NULL); // 舊視窗會自己重新連線；沒連上再開新的
  else new_page();
}

static DWORD WINAPI reader(LPVOID p) {
  struct { HANDLE out, proc; int gen; } a = *(typeof(a) *)p;
  free(p);
  char buf[512];
  char line[4096];
  int len = 0;
  DWORD n;
  while (ReadFile(a.out, buf, sizeof buf, &n, NULL) && n)
    for (DWORD i = 0; i < n; i++) {
      if (buf[i] == '\n') { line[len] = 0; PostMessageW(wnd, WM_LINE, a.gen, (LPARAM)_strdup(line)); len = 0; }
      else if (len < 4095) line[len++] = buf[i];
    }
  CloseHandle(a.out);
  WaitForSingleObject(a.proc, 10000);
  DWORD code = 1;
  GetExitCodeProcess(a.proc, &code);
  PostMessageW(wnd, WM_CHILD, a.gen, code);
  return 0;
}

static BOOL start_server(void) {
  wchar_t dir[MAX_PATH], cmd[MAX_PATH * 3];
  GetModuleFileNameW(NULL, dir, MAX_PATH);
  *wcsrchr(dir, L'\\') = 0;
  swprintf(cmd, MAX_PATH * 3, L"\"%ls\\SofaReelServer.exe\" \"%ls\\app\\server.js\"", dir, dir);
  SECURITY_ATTRIBUTES sa = { sizeof sa, NULL, TRUE };
  HANDLE inR, inW, outR, outW;
  if (!CreatePipe(&inR, &inW, &sa, 0) || !CreatePipe(&outR, &outW, &sa, 0)) return FALSE;
  SetHandleInformation(inW, HANDLE_FLAG_INHERIT, 0);
  SetHandleInformation(outR, HANDLE_FLAG_INHERIT, 0);
  HANDLE nul = CreateFileW(L"NUL", GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa, OPEN_EXISTING, 0, NULL);
  STARTUPINFOW si = { sizeof si };
  si.dwFlags = STARTF_USESTDHANDLES;
  si.hStdInput = inR; si.hStdOutput = outW; si.hStdError = nul;
  PROCESS_INFORMATION pi;
  SetEnvironmentVariableW(L"SOFAREEL_TRAY", L"1");
  BOOL ok = CreateProcessW(NULL, cmd, NULL, NULL, TRUE, CREATE_SUSPENDED | CREATE_NO_WINDOW, NULL, dir, &si, &pi);
  CloseHandle(inR); CloseHandle(outW); CloseHandle(nul);
  if (!ok) { CloseHandle(inW); CloseHandle(outR); return FALSE; }
  AssignProcessToJobObject(job, pi.hProcess); // 啟動器若被強制關閉，伺服器與轉檔程序一起結束
  ResumeThread(pi.hThread);
  CloseHandle(pi.hThread);
  child = pi.hProcess;
  childIn = inW;
  port = pages = tv = 0;
  gen++;
  struct { HANDLE out, proc; int gen; } *a = malloc(sizeof *a);
  a->out = outR; a->proc = child; a->gen = gen;
  CloseHandle(CreateThread(NULL, 0, reader, a, 0, NULL));
  tip();
  return TRUE;
}

static void stop_server(void) {
  send_line(restarting ? "restart\n" : "quit\n");
  SetTimer(wnd, T_QUIT, 5000, NULL); // 沒有回應就強制結束
}
static BOOL confirm_tv(const wchar_t *text) {
  if (!tv) return TRUE;
  return MessageBoxW(wnd, text, APP, MB_YESNO | MB_ICONQUESTION | MB_SETFOREGROUND) == IDYES;
}
static void do_restart(void) { if (!quitting && !restarting) { restarting = TRUE; show_splash(); stop_server(); } }

// 執行已核對過的安裝程式。Windows 會跳出一次權限確認；安裝程式會關閉並重新開啟播放器
static DWORD WINAPI updater(LPVOID p) {
  SHELLEXECUTEINFOW s = { sizeof s };
  s.fMask = SEE_MASK_FLAG_NO_UI | SEE_MASK_NOASYNC;
  s.lpVerb = L"runas";
  s.lpFile = p;
  s.lpParameters = L"/S /UPDATE";
  s.nShow = SW_SHOWNORMAL;
  PostMessageW(wnd, WM_UPDATED, ShellExecuteExW(&s), 0);
  free(p);
  return 0;
}
// 在檔案總管中選取檔案，或打開資料夾。不會執行檔案
static DWORD WINAPI revealer(LPVOID p) {
  wchar_t *path = p;
  DWORD attr = GetFileAttributesW(path);
  if (attr != INVALID_FILE_ATTRIBUTES) {
    CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
    // 圖示程式在背景，Windows 預設不讓它把視窗帶到前面；送一個空的輸入事件可取得允許
    INPUT in = { 0 };
    in.type = INPUT_MOUSE;
    SendInput(1, &in, sizeof in);
    AllowSetForegroundWindow(ASFW_ANY);
    if (attr & FILE_ATTRIBUTE_DIRECTORY) ShellExecuteW(NULL, L"explore", path, NULL, NULL, SW_SHOWNORMAL);
    else {
      LPITEMIDLIST id = ILCreateFromPathW(path);
      if (id) { SHOpenFolderAndSelectItems(id, 0, NULL, 0); ILFree(id); }
    }
    CoUninitialize();
  }
  free(path);
  return 0;
}
static void run_with_path(LPTHREAD_START_ROUTINE fn, const char *path) {
  wchar_t *w = malloc(4096 * sizeof *w);
  if (!MultiByteToWideChar(CP_UTF8, 0, path, -1, w, 4096)) { free(w); return; }
  CloseHandle(CreateThread(NULL, 0, fn, w, 0, NULL));
}

static void on_line(char *s) {
  if (!strncmp(s, "READY ", 6)) {
    port = atoi(s + 6);
    if (pending[0]) { send_file(pending); pending[0] = 0; }
    tip();
    restarting = FALSE;
    open_page();
  } else if (!strncmp(s, "PAGES ", 6)) {
    pages = atoi(s + 6);
    if (pages) { hide_splash(); KillTimer(wnd, T_REOPEN); }
  } else if (!strncmp(s, "TV ", 3)) {
    tv = atoi(s + 3);
    SetThreadExecutionState(tv ? ES_CONTINUOUS | ES_SYSTEM_REQUIRED : ES_CONTINUOUS); // 投影時不讓電腦睡眠
    tip();
  } else if (!strcmp(s, "KEEP")) balloon(T("電視會繼續播放", "The TV keeps playing"), T("要控制播放或結束，請點右下角的沙發放映室圖示。", "To control playback or quit, use the SofaReel icon here."));
  else if (!strcmp(s, "RESTART")) do_restart();
  else if (!strncmp(s, "LANG ", 5)) { set_language(!strncmp(s + 5, "en", 2)); tip(); }
  else if (!strncmp(s, "UPDATE ", 7)) run_with_path(updater, s + 7);
  else if (!strncmp(s, "REVEAL ", 7)) run_with_path(revealer, s + 7);
  else if (!strncmp(s, "EXPLORE ", 8)) run_with_path(revealer, s + 8);
}

static void menu(void) {
  POINT p;
  GetCursorPos(&p);
  HMENU m = CreatePopupMenu();
  AppendMenuW(m, MF_STRING | MF_GRAYED, 0, !port ? T("啟動中…", "Starting…") : tv ? T("正在投影到電視", "Casting to TV") : T("執行中", "Running"));
  AppendMenuW(m, MF_SEPARATOR, 0, NULL);
  AppendMenuW(m, MF_STRING, ID_OPEN, T("開啟播放器", "Open SofaReel"));
  AppendMenuW(m, MF_STRING, ID_RESTART, T("重新啟動", "Restart"));
  AppendMenuW(m, MF_STRING, ID_QUIT, T("結束", "Quit"));
  SetMenuDefaultItem(m, ID_OPEN, FALSE);
  SetForegroundWindow(wnd);
  TrackPopupMenu(m, TPM_RIGHTBUTTON | TPM_BOTTOMALIGN, p.x, p.y, 0, wnd, NULL);
  PostMessageW(wnd, WM_NULL, 0, 0);
  DestroyMenu(m);
}

static LRESULT CALLBACK proc(HWND h, UINT m, WPARAM w, LPARAM l) {
  if (m == taskbarCreated && m) { tip(); return 0; } // 檔案總管重開後補回圖示
  switch (m) {
    case WM_TRAY:
      if (LOWORD(l) == WM_LBUTTONUP || LOWORD(l) == NIN_BALLOONUSERCLICK) open_page();
      else if (LOWORD(l) == WM_RBUTTONUP) menu();
      return 0;
    case WM_COMMAND:
      if (LOWORD(w) == ID_OPEN) open_page();
      else if (LOWORD(w) == ID_RESTART) { if (confirm_tv(T("電視正在播放，重新啟動後會停止。確定要重新啟動嗎？", "The TV is playing and will stop. Restart SofaReel?"))) do_restart(); }
      else if (LOWORD(w) == ID_QUIT && confirm_tv(T("電視正在播放，結束後會停止。確定要結束嗎？", "The TV is playing and will stop. Quit SofaReel?"))) { quitting = TRUE; stop_server(); }
      return 0;
    case WM_COPYDATA: { // 又點了一次桌面圖示，或從右鍵選單開影片
      COPYDATASTRUCT *c = (COPYDATASTRUCT *)l;
      const wchar_t *f = c->lpData;
      if (c->cbData >= 2 && c->cbData < sizeof pending && !f[c->cbData / 2 - 1] && f[0]) {
        if (port) send_file(f); else wcscpy(pending, f);
      }
      open_page();
      return TRUE;
    }
    case WM_LINE:
      if ((int)w == gen) on_line((char *)l);
      free((void *)l);
      return 0;
    case WM_CHILD:
      if ((int)w != gen) return 0;
      KillTimer(h, T_QUIT);
      CloseHandle(childIn); CloseHandle(child);
      childIn = child = NULL;
      port = tv = 0;
      SetThreadExecutionState(ES_CONTINUOUS);
      if (restarting && start_server()) return 0;
      hide_splash();
      if (!quitting && l != 0) {
        if (MessageBoxW(h, T("沙發放映室意外停止了。要重新啟動嗎？", "SofaReel stopped unexpectedly. Start it again?"), APP, MB_YESNO | MB_ICONWARNING | MB_SETFOREGROUND) == IDYES) { restarting = TRUE; show_splash(); if (start_server()) return 0; }
      }
      DestroyWindow(h);
      return 0;
    case WM_UPDATED:
      send_line(w ? "update-started\n" : "update-cancelled\n");
      return 0;
    case WM_TIMER:
      KillTimer(h, w);
      if (w == T_SPLASH) hide_splash();
      else if (w == T_REOPEN) { if (!pages) new_page(); }
      else if (w == T_QUIT && child) TerminateProcess(child, 0);
      return 0;
    case WM_ENDSESSION:
      if (w) send_line("quit\n");
      return 0;
    case WM_DESTROY:
      Shell_NotifyIconW(NIM_DELETE, &nid);
      PostQuitMessage(0);
      return 0;
  }
  return DefWindowProcW(h, m, w, l);
}

int WINAPI wWinMain(HINSTANCE inst, HINSTANCE prev, PWSTR cmdline, int show) {
  (void)prev; (void)cmdline; (void)show;
  load_language();
  int argc;
  wchar_t **argv = CommandLineToArgvW(GetCommandLineW(), &argc);
  // sofareel: 連結只用來啟動，內容一律忽略
  if (argc > 1 && _wcsnicmp(argv[1], L"sofareel:", 11)) GetFullPathNameW(argv[1], 32767, pending, NULL);

  CreateMutexW(NULL, FALSE, L"Local\\SofaReelTray");
  if (GetLastError() == ERROR_ALREADY_EXISTS) {
    HWND h = NULL;
    for (int i = 0; i < 30 && !(h = FindWindowW(CLS, NULL)); i++) Sleep(100);
    if (h) {
      DWORD pid;
      GetWindowThreadProcessId(h, &pid);
      AllowSetForegroundWindow(pid);
      COPYDATASTRUCT c = { 1, (DWORD)(wcslen(pending) + 1) * 2, pending };
      SendMessageTimeoutW(h, WM_COPYDATA, 0, (LPARAM)&c, SMTO_ABORTIFHUNG, 5000, NULL);
    }
    return 0;
  }
  icon = LoadImageW(inst, MAKEINTRESOURCEW(1), IMAGE_ICON, 0, 0, LR_DEFAULTSIZE);
  WNDCLASSW wc = { 0 };
  wc.hInstance = inst; wc.hIcon = icon;
  wc.lpfnWndProc = proc; wc.lpszClassName = CLS;
  RegisterClassW(&wc);
  wc.lpfnWndProc = splash_proc; wc.lpszClassName = L"SofaReelSplash";
  wc.hbrBackground = CreateSolidBrush(RGB(21, 28, 32)); wc.hCursor = LoadCursorW(NULL, (LPCWSTR)IDC_APPSTARTING);
  RegisterClassW(&wc);
  taskbarCreated = RegisterWindowMessageW(L"TaskbarCreated");
  wnd = CreateWindowExW(0, CLS, APP, 0, 0, 0, 0, 0, NULL, NULL, inst, NULL);

  nid.cbSize = sizeof nid;
  nid.hWnd = wnd; nid.uID = 1; nid.uCallbackMessage = WM_TRAY;
  nid.hIcon = LoadImageW(inst, MAKEINTRESOURCEW(1), IMAGE_ICON, GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), 0);
  tip();

  job = CreateJobObjectW(NULL, NULL);
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION li = { 0 };
  li.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  SetInformationJobObject(job, JobObjectExtendedLimitInformation, &li, sizeof li);

  show_splash();
  if (!start_server()) {
    hide_splash();
    MessageBoxW(NULL, T("找不到播放器元件，請重新安裝。", "A SofaReel component is missing. Please reinstall."), APP, MB_ICONERROR);
    DestroyWindow(wnd);
  }
  MSG msg;
  while (GetMessageW(&msg, NULL, 0, 0) > 0) { TranslateMessage(&msg); DispatchMessageW(&msg); }
  return 0;
}
