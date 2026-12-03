# -*- coding: utf-8 -*-
# 仅测试用：把「和大人」窗口临时提到最前（TOPMOST），方便在窗口被遮挡时做点击/拖拽验证。
# 用法: python tools/pet-top.py [on|off]
import sys
import ctypes
import ctypes.wintypes

try:
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
except Exception:
    pass

u = ctypes.windll.user32
HWND_TOPMOST = -1
HWND_NOTOPMOST = -2
SWP_NOMOVE = 0x0002
SWP_NOSIZE = 0x0001
SWP_NOACTIVATE = 0x0010

EnumProc = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.wintypes.HWND, ctypes.wintypes.LPARAM)

found = []


def cb(hwnd, _):
    n = u.GetWindowTextLengthW(hwnd)
    t = ctypes.create_unicode_buffer(n + 1)
    u.GetWindowTextW(hwnd, t, n + 1)
    if t.value == '和大人':
        found.append(hwnd)
    return True


u.EnumWindows(EnumProc(cb), 0)
if not found:
    raise SystemExit('未找到和大人窗口')

mode = sys.argv[1] if len(sys.argv) > 1 else 'on'
ins = HWND_TOPMOST if mode == 'on' else HWND_NOTOPMOST
for hwnd in found:
    u.SetWindowPos(hwnd, ins, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE)
print('topmost', mode, [hex(h) for h in found])
