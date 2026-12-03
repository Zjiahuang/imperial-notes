# -*- coding: utf-8 -*-
# 真实鼠标驱动（Windows user32），用于验证桌宠的点击/拖拽链路。
# 用法:
#   python tools/pet-realmouse.py move  1519 892
#   python tools/pet-realmouse.py click 1519 892
#   python tools/pet-realmouse.py drag  1519 892 1400 800
import sys
import time
import ctypes
import ctypes.wintypes

# 高 DPI 屏必须声明 per-monitor aware，否则 SetCursorPos 收到的是被系统缩放的虚拟坐标，
# 算出来的位置会偏掉（本机 150%：物理 2560x1600 / 逻辑 1707x1067）
try:
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
except Exception:
    try:
        ctypes.windll.user32.SetProcessDPIAware()
    except Exception:
        pass

u = ctypes.windll.user32
LEFTDOWN, LEFTUP = 0x0002, 0x0004


def move(x, y):
    u.SetCursorPos(int(x), int(y))


def down():
    u.mouse_event(LEFTDOWN, 0, 0, 0, 0)


def up():
    u.mouse_event(LEFTUP, 0, 0, 0, 0)


def main():
    mode = sys.argv[1]
    if mode == 'pos':
        pt = ctypes.wintypes.POINT()
        u.GetCursorPos(ctypes.byref(pt))
        print('cursor', pt.x, pt.y)
        return
    x, y = int(sys.argv[2]), int(sys.argv[3])

    if mode == 'move':
        for i in range(1, 6):
            move(x - 60 + i * 12, y - 60 + i * 12)
            time.sleep(0.03)
        move(x, y)
        time.sleep(0.25)
        print('moved to', x, y)
        return

    if mode == 'click':
        move(x - 30, y - 30)
        time.sleep(0.05)
        move(x, y)
        time.sleep(0.18)
        down()
        time.sleep(0.04)
        up()
        time.sleep(0.35)
        print('clicked at', x, y)
        return

    if mode == 'enterclick':
        # 模拟「鼠标一移到角色上就立刻按下」的最坏情况
        settle = (int(sys.argv[4]) if len(sys.argv) > 4 else 40) / 1000.0
        move(x - 120, y - 90)
        time.sleep(0.05)
        move(x, y)
        time.sleep(settle)
        down()
        time.sleep(0.03)
        up()
        time.sleep(0.35)
        print('enterclick settle', settle)
        return

    if mode == 'multi':
        n = int(sys.argv[4])
        move(x, y)
        time.sleep(0.2)
        for _ in range(n):
            down()
            time.sleep(0.03)
            up()
            time.sleep(0.12)
        time.sleep(0.4)
        print('multi click x', n, 'at', x, y)
        return

    if mode == 'dragpath':
        # 模拟真实拖拽：高频小步移动（默认 120Hz 采样，约 1.5 秒）
        x2, y2 = int(sys.argv[4]), int(sys.argv[5])
        steps = int(sys.argv[6]) if len(sys.argv) > 6 else 90
        gap = (int(sys.argv[7]) if len(sys.argv) > 7 else 16) / 1000.0
        move(x, y)
        time.sleep(0.25)
        down()
        time.sleep(0.3)  # 超过 200ms 阈值，进入拖拽模式
        for i in range(1, steps + 1):
            # 加一点正弦扰动，模拟手腕曲线
            import math
            k = i / steps
            move(x + (x2 - x) * k, y + (y2 - y) * k + math.sin(k * 6.28) * 18)
            time.sleep(gap)
        time.sleep(0.15)
        up()
        time.sleep(0.5)
        print('dragpath', (x, y), '->', (x2, y2), 'steps', steps, 'gap', gap)
        return

    if mode == 'drag':
        x2, y2 = int(sys.argv[4]), int(sys.argv[5])
        move(x, y)
        time.sleep(0.2)
        down()
        time.sleep(0.32)  # 超过 200ms 阈值，进入拖拽模式
        n = 12
        for i in range(1, n + 1):
            move(x + (x2 - x) * i / n, y + (y2 - y) * i / n)
            time.sleep(0.02)
        time.sleep(0.15)
        up()
        time.sleep(0.45)
        print('dragged', (x, y), '->', (x2, y2))
        return

    raise SystemExit('unknown mode')


main()
