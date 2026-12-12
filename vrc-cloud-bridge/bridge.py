#!/usr/bin/env python3
"""
LiquidHome 云端 VRChat 状态监控服务（适用于 1Panel / Docker 容器常驻运行）
- 不保存明文密码，仅保存 auth / twoFactorAuth Cookie（0600 权限）
- 自动热加载重新登录后的 session.json，无需重启容器
- 识别房间隐私类型（Public / Friends+ / Invite / Private）并推送至 LiquidHome
- 可选低频同步新好友到后台好感度待整理队列
- Cookie 失效或同步异常时自动向站点发送告警触发 SMTP 邮件提醒
"""

from __future__ import annotations

import datetime
import getpass
import json
import os
import re
import signal
import stat
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

import requests
from requests.auth import HTTPBasicAuth

from vrc_protocol import instance_privacy, signed_request

VRC_API_BASE = "https://api.vrchat.cloud/api/1"
DEFAULT_UA = "LiquidHomeVRCBridge/1.0 (+https://github.com/XiGuaOhh/LiquidHome)"
WORLD_CACHE_TTL = 1800
GROUPS_CACHE_TTL = 3600

_STOP = False


def _on_signal(signum, _frame):
    global _STOP
    _STOP = True


signal.signal(signal.SIGTERM, _on_signal)
signal.signal(signal.SIGINT, _on_signal)


def log(msg: str) -> None:
    ts = time.strftime("%Y-%m-%d %H:%M:%S")
    print(f"[{ts}] {msg}", flush=True)


def data_dir() -> Path:
    d = Path(os.environ.get("DATA_DIR", "./data")).absolute()
    d.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = d.lstat()
    if not stat.S_ISDIR(info.st_mode) or (
        os.name == "posix" and (info.st_uid != os.geteuid() or info.st_mode & 0o077)
    ):
        raise RuntimeError("桥接数据目录必须由当前用户独占，并具有 0700 权限。")
    return d


def session_path() -> Path:
    return data_dir() / "session.json"


def usage_path() -> Path:
    return data_dir() / "usage.json"


def atomic_write_json(path: Path, payload: Any) -> None:
    fd, name = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    tmp = Path(name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as output:
            json.dump(payload, output, ensure_ascii=False, indent=2)
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


def load_json(path: Path, default: Any) -> Any:
    try:
        info = path.lstat()
    except FileNotFoundError:
        return default
    if not stat.S_ISREG(info.st_mode) or (
        os.name == "posix" and (info.st_uid != os.geteuid() or info.st_mode & 0o077)
    ):
        raise RuntimeError(f"桥接数据文件 {path.name} 必须是当前用户独占的普通文件。")
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (ValueError, UnicodeError):
        return default


def make_vrc_session(cookies_dict: dict[str, str] | None = None) -> requests.Session:
    s = requests.Session()
    ua = (os.environ.get("VRC_USER_AGENT") or DEFAULT_UA).strip() or DEFAULT_UA
    s.headers.update({"User-Agent": ua, "Accept": "application/json"})
    if cookies_dict:
        for k, v in cookies_dict.items():
            if v:
                s.cookies.set(k, str(v), domain="api.vrchat.cloud", path="/", secure=True)
    return s


def save_vrc_cookies(s: requests.Session) -> None:
    saved: dict[str, str] = {}
    for c in s.cookies:
        if c.name in ("auth", "twoFactorAuth") and c.value:
            saved[c.name] = c.value
    if "auth" not in saved:
        raise RuntimeError("未获取到 auth Cookie，保存失败。")
    atomic_write_json(session_path(), {"cookies": saved, "saved_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())})


def parse_location(location: str, user_state: str = "", instance_type: str = "") -> tuple[str, str, str]:
    """
    解析 VRChat location 为 (instance_privacy, world_id, state_hint)
    privacy: offline | private | invite | invite_plus | friends | friends_plus | group_public | public
    注意：/auth/user 顶层 state 在游戏内可能仍返回 offline，因此不再用 user_state 强制判离线。
    """
    loc = (location or "").strip()
    low_loc = loc.lower()
    if not loc or low_loc == "offline":
        return ("offline", "", "")
    if low_loc == "private":
        return ("private", "", "private")
    if low_loc == "traveling":
        return ("private", "", "traveling")

    world_id = loc.split(":", 1)[0]
    if not re.match(r"^wrld_[a-zA-Z0-9_-]+$", world_id):
        world_id = ""

    return (instance_privacy(loc, instance_type), world_id, "")


def normalize_status(raw_status: str, user_state: str, location: str) -> str:
    st = (raw_status or "").strip().lower()
    loc = (location or "").strip().lower()
    if not loc or loc == "offline":
        return "offline"
    if st in ("active", "join me", "ask me", "busy"):
        return st
    return "active"


def resolve_user_presence(user: dict[str, Any]) -> tuple[str, str, str, str]:
    """
    从 VRChat /auth/user 返回体中解析实时在线状态、房间隐私与世界 ID。
    优先读取 presence.{world, instance, instanceType, travelingToWorld, travelingToInstance, status}。
    返回: (status, privacy, world_id, state_hint)
    """
    presence = user.get("presence") if isinstance(user.get("presence"), dict) else {}
    p_world = str(presence.get("world") or "").strip()
    p_inst = str(presence.get("instance") or "").strip()
    p_itype = str(presence.get("instanceType") or "").strip()
    t_world = str(presence.get("travelingToWorld") or "").strip()
    t_inst = str(presence.get("travelingToInstance") or "").strip()
    top_loc = str(user.get("location") or "").strip()

    def _combine(w: str, inst: str) -> str:
        if inst and inst.lower() != "offline" and ":" not in w:
            return f"{w}:{inst}"
        return w

    location = ""
    if p_world and p_world.lower() not in ("offline", "traveling"):
        location = _combine(p_world, p_inst)
    elif t_world and t_world.lower() not in ("offline", "traveling"):
        location = _combine(t_world, t_inst)
    elif p_world.lower() == "traveling":
        location = "traveling"
    elif top_loc and top_loc.lower() != "offline":
        location = top_loc

    if not location:
        return ("offline", "offline", "", "")

    privacy, world_id, state_hint = parse_location(location, "", p_itype)
    if privacy == "offline":
        return ("offline", "offline", "", "")

    raw_status = str(presence.get("status") or user.get("status") or "").strip().lower()
    status = raw_status if raw_status in ("active", "join me", "ask me", "busy") else "active"
    return (status, privacy, world_id, state_hint)


def sign_and_post(endpoint: str, secret: str, payload: dict[str, Any], action: str = "status") -> tuple[int, dict[str, Any]]:
    url, body, headers = signed_request(endpoint, secret, payload, action)
    headers["User-Agent"] = (os.environ.get("VRC_USER_AGENT") or DEFAULT_UA).strip() or DEFAULT_UA
    resp = requests.post(url, data=body, headers=headers, timeout=15, allow_redirects=False)
    try:
        data = resp.json()
    except Exception:
        data = {"raw": resp.text[:200]}
    return resp.status_code, data if isinstance(data, dict) else {}


class UsageTracker:
    def __init__(self, poll_seconds: int = 120) -> None:
        self.max_gap = max(600, min(poll_seconds, 3600) * 2)
        self.file = usage_path()
        raw = load_json(self.file, {})
        self.previous_day = raw.get("previousDay")
        self.date = str(raw.get("date") or time.strftime("%Y-%m-%d"))
        self.today_seconds = max(0, int(raw.get("todaySeconds", 0)))
        self.session_seconds = 0
        self.last_online_ts: float | None = None

    def update(self, is_online: bool, now_ts: float) -> tuple[int, int]:
        now = datetime.datetime.fromtimestamp(now_ts)
        today = now.date().isoformat()
        elapsed = 0
        if is_online and self.last_online_ts is not None:
            elapsed = min(self.max_gap, max(0, int(now_ts) - int(self.last_online_ts)))
        today_delta = elapsed
        if today != self.date:
            midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
            today_delta = min(elapsed, max(0, int(now_ts) - int(midnight.timestamp())))
            before_midnight = elapsed - today_delta
            # Repeat the closing total until tomorrow so a lost heartbeat is harmless.
            self.previous_day = {
                "date": self.date,
                "seconds": min(86400, self.today_seconds + before_midnight),
                "delta": before_midnight,
            } if before_midnight else None
            self.date = today
            self.today_seconds = 0
        self.today_seconds = min(86400, self.today_seconds + today_delta)
        self.session_seconds = min(864000, self.session_seconds + elapsed) if is_online else 0
        self.last_online_ts = now_ts if is_online else None
        atomic_write_json(self.file, {
            "date": self.date, "todaySeconds": self.today_seconds, "previousDay": self.previous_day,
        })
        return self.session_seconds, self.today_seconds


class VrcMonitor:
    def __init__(self) -> None:
        self.endpoint = (os.environ.get("LH_ENDPOINT") or "").strip()
        self.secret = (os.environ.get("LH_SECRET") or "").strip()
        if not self.endpoint or len(self.secret) < 32:
            raise RuntimeError("请先在环境变量中正确配置 LH_ENDPOINT 与至少 32 位的 LH_SECRET。")

        raw_poll = int(os.environ.get("POLL_INTERVAL_SECONDS", "120") or 120)
        self.poll_seconds = max(60, min(3600, raw_poll))
        raw_fsync = int(os.environ.get("FRIEND_SYNC_INTERVAL_SECONDS") or 0)
        self.friend_sync_seconds = 0 if raw_fsync <= 0 else max(300, min(86400, raw_fsync))

        self.session: requests.Session | None = None
        self.session_mtime: float = -1.0
        self.usage = UsageTracker(self.poll_seconds)
        self.world_cache: dict[str, tuple[float, str]] = {}
        self.groups_cache: tuple[float, list[dict[str, str]]] = (0.0, [])
        self.last_friend_sync: float = 0.0
        self.in_auth_error = False
        self.consecutive_errors = 0

    def reload_session_if_needed(self) -> bool:
        sp = session_path()
        if not sp.is_file():
            self.session = None
            return False
        mtime = sp.stat().st_mtime
        if self.session is not None and mtime == self.session_mtime:
            return True
        saved = load_json(sp, {})
        cookies = saved.get("cookies") if isinstance(saved, dict) else None
        if not isinstance(cookies, dict) or not cookies.get("auth"):
            self.session = None
            return False
        self.session = make_vrc_session(cookies)
        self.session_mtime = mtime
        self.in_auth_error = False
        self.consecutive_errors = 0
        log("已加载 VRChat session Cookie。")
        return True

    def send_alert(self, alert_type: str, message: str) -> None:
        try:
            code, res = sign_and_post(self.endpoint, self.secret, {"type": alert_type, "message": message}, action="alert")
            log(f"已向站点上报 [{alert_type}] (HTTP {code}): {res.get('message', '')}")
        except Exception as exc:
            log(f"上报站点告警失败: {exc}")

    def fetch_world_name(self, world_id: str) -> str:
        if not world_id or not self.session:
            return ""
        now = time.time()
        cached = self.world_cache.get(world_id)
        if cached and now - cached[0] < WORLD_CACHE_TTL:
            return cached[1]
        try:
            r = self.session.get(f"{VRC_API_BASE}/worlds/{world_id}", timeout=12)
            if r.status_code == 200:
                name = str((r.json() or {}).get("name") or "").strip()
                if name:
                    self.world_cache[world_id] = (now, name)
                    return name
        except Exception:
            pass
        return cached[1] if cached else ""

    def fetch_represented_groups(self, user_id: str) -> list[dict[str, str]]:
        now = time.time()
        if now - self.groups_cache[0] < GROUPS_CACHE_TTL:
            return self.groups_cache[1]
        if not user_id or not self.session:
            return []
        try:
            r = self.session.get(f"{VRC_API_BASE}/users/{user_id}/groups/represented", timeout=12)
            if r.status_code == 200 and isinstance(r.json(), list):
                groups = []
                for g in r.json()[:4]:
                    if isinstance(g, dict) and g.get("name") and g.get("iconUrl"):
                        groups.append({"name": str(g["name"])[:60], "icon": str(g["iconUrl"])})
                self.groups_cache = (now, groups)
                return groups
        except Exception:
            pass
        return self.groups_cache[1]

    def sync_friends_once(self) -> None:
        if not self.session or self.friend_sync_seconds <= 0:
            return
        friends: list[dict[str, str]] = []
        seen_names: set[str] = set()
        for offline_flag in ("false", "true"):
            offset = 0
            while len(friends) < 1500:
                r = self.session.get(
                    f"{VRC_API_BASE}/auth/user/friends",
                    params={"offline": offline_flag, "n": 100, "offset": offset},
                    timeout=15,
                )
                if r.status_code == 401:
                    raise PermissionError("VRChat Cookie 已失效 (401)")
                if r.status_code != 200:
                    break
                batch = r.json()
                if not isinstance(batch, list) or not batch:
                    break
                for item in batch:
                    if not isinstance(item, dict):
                        continue
                    dn = str(item.get("displayName") or "").strip()
                    uid = str(item.get("id") or "").strip()
                    if dn and dn.lower() not in seen_names:
                        seen_names.add(dn.lower())
                        friends.append({"id": uid, "display_name": dn})
                if len(batch) < 100:
                    break
                offset += 100
                time.sleep(1.2)
        if not friends:
            return
        code, res = sign_and_post(self.endpoint, self.secret, {"friends": friends}, action="sync_friends")
        if code == 200:
            if res.get("skipped"):
                log("好友同步跳过：站点后台未开启新好友入队开关。")
            else:
                log(f"好友列表核对完成：共 {len(friends)} 位，新增待整理 {res.get('added', 0)} 位。")
        else:
            log(f"同步好友列表返回 HTTP {code}: {res}")

    def poll_once(self) -> bool:
        if not self.reload_session_if_needed() or not self.session:
            log("尚未找到 session.json，请在容器终端运行: python bridge.py login")
            return False

        now = time.time()
        resp = self.session.get(f"{VRC_API_BASE}/auth/user", timeout=15)
        if resp.status_code in (401, 403):
            if not self.in_auth_error:
                self.in_auth_error = True
                self.send_alert("auth_expired", f"VRChat API 返回 HTTP {resp.status_code}，登录态 Cookie 已失效，请进入容器终端重新执行 login。")
            return False

        if resp.status_code != 200:
            raise RuntimeError(f"VRChat /auth/user 返回 HTTP {resp.status_code}")

        user = resp.json()
        if not isinstance(user, dict) or user.get("requiresTwoFactorAuth"):
            if not self.in_auth_error:
                self.in_auth_error = True
                self.send_alert("auth_expired", "VRChat 要求重新进行二步验证 (2FA)，请进入容器终端重新执行 login。")
            return False

        # 若有新 Cookie 下发则更新落盘
        try:
            if any(c.name == "auth" for c in resp.cookies):
                save_vrc_cookies(self.session)
        except Exception:
            pass

        status, privacy, world_id, _ = resolve_user_presence(user)
        is_online = status != "offline"

        world_name = ""
        if is_online and privacy in ("public", "group_public"):
            world_name = self.fetch_world_name(world_id) or world_id

        session_sec, today_sec = self.usage.update(is_online, now)
        badges = []
        for b in (user.get("badges") or [])[:6]:
            if isinstance(b, dict) and b.get("badgeName") and b.get("badgeImageUrl"):
                badges.append({"name": str(b["badgeName"])[:60], "image": str(b["badgeImageUrl"])})

        groups = self.fetch_represented_groups(str(user.get("id") or ""))
        ttl = max(180, self.poll_seconds * 2)
        payload = {
            "display_name": str(user.get("displayName") or "VRChat User")[:80],
            "status": status,
            "instance_privacy": privacy if is_online else "offline",
            "status_description": str(user.get("statusDescription") or "")[:180],
            "world_label": world_name[:120] if is_online else "",
            "avatar_url": str(user.get("currentAvatarThumbnailImageUrl") or user.get("currentAvatarImageUrl") or ""),
            "cover_url": str(user.get("profilePicOverride") or ""),
            "bio": str(user.get("bio") or "")[:1200],
            "pronouns": str(user.get("pronouns") or "")[:60],
            "joined_date": str(user.get("date_joined") or "")[:30],
            "badges": badges,
            "groups": groups,
            "session_seconds": session_sec,
            "today_seconds": today_sec,
            "previous_day": self.usage.previous_day,
            "poll_interval_seconds": self.poll_seconds,
            "ttl_seconds": ttl,
        }
        code, res = sign_and_post(self.endpoint, self.secret, payload)
        if code != 200 or not res.get("success"):
            raise RuntimeError(f"推送站点失败 HTTP {code}: {res}")

        if self.in_auth_error or self.consecutive_errors > 0:
            self.in_auth_error = False
            self.consecutive_errors = 0

        log("VRChat 状态已推送。")

        if (
            res.get("friend_sync_enabled") is True
            and self.friend_sync_seconds > 0
            and now - self.last_friend_sync >= self.friend_sync_seconds
        ):
            self.last_friend_sync = now
            try:
                self.sync_friends_once()
            except PermissionError as p_err:
                if not self.in_auth_error:
                    self.in_auth_error = True
                    self.send_alert("auth_expired", str(p_err))
            except Exception as f_err:
                log(f"好友同步出错（稍后重试）: {f_err}")
        return True


def cmd_login() -> None:
    print("=== LiquidHome VRChat 云端监控登录向导 ===")
    print("说明：账号密码仅用于向 VRChat 官方换取 Session Cookie，绝不保存明文密码。\n")
    username = input("VRChat 用户名 / 邮箱: ").strip()
    password = getpass.getpass("VRChat 密码（输入时不显示）: ")
    if not username or not password:
        print("账号或密码不能为空。")
        sys.exit(1)

    s = make_vrc_session()
    r = s.get(f"{VRC_API_BASE}/auth/user", auth=HTTPBasicAuth(username, password), timeout=15)
    if r.status_code != 200:
        print(f"登录失败 (HTTP {r.status_code}): {r.text[:240]}")
        sys.exit(1)

    info = r.json()
    tfa = info.get("requiresTwoFactorAuth")
    if isinstance(tfa, list) and tfa:
        print(f"\n检测到二步验证方式：{', '.join(tfa)}")
        chosen = "emailOtp" if "emailOtp" in tfa else ("totp" if "totp" in tfa else tfa[0])
        endpoint_map = {"emailOtp": "emailotp", "totp": "totp", "otp": "otp"}
        verify_ep = endpoint_map.get(chosen, chosen.lower())
        code = input(f"请输入 {chosen} 验证码: ").strip()
        vr = s.post(f"{VRC_API_BASE}/auth/twofactorauth/{verify_ep}/verify", json={"code": code}, timeout=15)
        if vr.status_code != 200 or not (vr.json() or {}).get("verified"):
            print(f"二步验证失败 (HTTP {vr.status_code}): {vr.text[:240]}")
            sys.exit(1)
        r = s.get(f"{VRC_API_BASE}/auth/user", timeout=15)
        if r.status_code != 200:
            print("验证后读取用户信息失败。")
            sys.exit(1)
        info = r.json()

    save_vrc_cookies(s)
    print(f"\n登录成功！当前账号：{info.get('displayName')}（Cookie 已保存至 {session_path()}，主容器会自动热加载生效）")


def cmd_set_cookie() -> None:
    print("=== 手动导入 VRChat auth Cookie ===")
    auth_val = getpass.getpass("请粘贴 VRChat auth Cookie 值 (authcookie_...): ").strip()
    tfa_val = getpass.getpass("可选粘贴 twoFactorAuth Cookie（没有可直接回车）: ").strip()
    if not auth_val:
        print("auth Cookie 不能为空。")
        sys.exit(1)
    s = make_vrc_session({"auth": auth_val, "twoFactorAuth": tfa_val})
    r = s.get(f"{VRC_API_BASE}/auth/user", timeout=15)
    if r.status_code != 200 or (r.json() or {}).get("requiresTwoFactorAuth"):
        print(f"Cookie 校验未通过 (HTTP {r.status_code})，可能已过期或仍需 2FA。")
        sys.exit(1)
    save_vrc_cookies(s)
    print(f"Cookie 有效！账号：{r.json().get('displayName')}，已保存至 {session_path()}。")


def cmd_debug() -> None:
    saved = load_json(session_path(), {})
    cookies = saved.get("cookies") if isinstance(saved, dict) else None
    if not isinstance(cookies, dict) or not cookies.get("auth"):
        print("尚未找到有效的 session.json，请先运行: python bridge.py login")
        sys.exit(1)

    s = make_vrc_session(cookies)
    r = s.get(f"{VRC_API_BASE}/auth/user", timeout=15)
    if r.status_code != 200:
        print(f"请求 /auth/user 失败 (HTTP {r.status_code})")
        sys.exit(1)

    user = r.json()
    if not isinstance(user, dict) or user.get("requiresTwoFactorAuth"):
        print("登录态已失效或仍需二步验证 (2FA)，请重新运行: python bridge.py login")
        sys.exit(1)

    status, privacy, world_id, _ = resolve_user_presence(user)
    out = {
        "status": status,
        "instance_privacy": privacy,
        "world_id": world_id if privacy in ("public", "group_public") else "",
    }
    print(json.dumps(out, ensure_ascii=False, indent=2))


def cmd_run(once: bool = False) -> None:
    mon = VrcMonitor()
    log(f"云端监控启动：轮询间隔={mon.poll_seconds}s，好友同步={'关闭' if mon.friend_sync_seconds == 0 else str(mon.friend_sync_seconds) + 's'}")
    while not _STOP:
        try:
            ok = mon.poll_once()
            if ok:
                mon.consecutive_errors = 0
        except Exception as exc:
            mon.consecutive_errors += 1
            log(f"轮询异常 (#{mon.consecutive_errors}): {exc}")
            if mon.consecutive_errors == 5:
                mon.send_alert("sync_error", f"VRChat 监控连续失败 5 次：{str(exc)[:160]}")
        if once:
            break
        wait = mon.poll_seconds if not mon.in_auth_error else max(mon.poll_seconds, 300)
        for _ in range(wait):
            if _STOP:
                break
            time.sleep(1)


def main() -> None:
    sub = (sys.argv[1] if len(sys.argv) > 1 else "run").lower()
    if sub == "login":
        cmd_login()
    elif sub in ("set-cookie", "cookie"):
        cmd_set_cookie()
    elif sub == "debug":
        cmd_debug()
    elif sub == "once":
        cmd_run(once=True)
    else:
        cmd_run(once=False)


if __name__ == "__main__":
    main()
