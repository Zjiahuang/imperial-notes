# -*- coding: utf-8 -*-
# 读取桌宠窗口在屏幕上的物理像素矩形（用于真鼠标定位）
# 用法: python tools/petwin.py
import ctypes
import ctypes.wintypes

try:
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
except Exception:
    pass

u = ctypes.windll.user32
k32 = ctypes.windll.kernel32
user32 = u

EnumWindows = u.EnumWindows
EnumWindowsProc = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.wintypes.HWND, ctypes.wintypes.LPARAM)

WNDENUMPROC = EnumWindowsProc


class RECT(ctypes.Structure):
    _fields_ = [('left', ctypes.c_long), ('top', ctypes.c_long),
                ('right', ctypes.c_long), ('bottom', ctypes.c_long)]


def pid_of(hwnd):
    pid = ctypes.wintypes.DWORD()
    u.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    return pid.value


results = []
target_names = ('奏折.exe',)


def cb(hwnd, lparam):
    if not u.IsWindowVisible(hwnd):
        return True
    n = u.GetWindowTextLengthW(hwnd)
    title = ctypes.create_unicode_buffer(n + 1)
    u.GetWindowTextW(hwnd, title, n + 1)
    r = RECT()
    u.GetWindowRect(hwnd, ctypes.byref(r))
    w = r.right - r.left
    h = r.bottom - r.top
    if w > 0 and h > 0 and w < 900 and h < 900:
        results.append((hwnd, title.value, r.left, r.top, w, h, pid_of(hwnd)))
    return True


cb_ref = WNDENUMPROC(cb)
EnumWindows(cb_ref, 0)

for hwnd, title, x, y, w, h, pid in results:
    print(f'hwnd=0x{hwnd:X} pid={pid} rect=({x},{y}) size={w}x{h} title={title!r}')
