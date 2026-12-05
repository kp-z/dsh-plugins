#!/usr/bin/env python3
"""给 Slowvale 站点打上我们自己的**交互垫片**（R571）。

为什么需要：这套前端只给「当前角色」开完整档案；点别人时它自己判成不存在、
连请求都不发，于是用户看到「请求的内容不存在或已失效」。小镇是单机控制台，
五个居民都归同一个人管，所以点别人就切到别人（select-role + 以他身份重开）。

脚本只改 index.html 一处（幂等：已打过就跳过），不动 assets 里的 bundle。
用法：python3 tools/install-site-patches.py /mnt/data/xcity-cloud/slowvale/site
"""
import io, sys

SHIM = """<script>
(function () {
  function currentRoleId() {
    var m = /[?&]role_id=([^&]+)/.exec(location.search);
    return m === null ? null : decodeURIComponent(m[1]);
  }
  document.addEventListener("click", function (event) {
    var row = event.target && event.target.closest ? event.target.closest("button.hud-person-row") : null;
    if (row === null) return;
    var name = (row.querySelector(".hud-person-row__name") || {}).textContent || "";
    if (name === "") return;
    var world = (location.pathname.match(/^\\/world\\/([^/]+)/) || [])[1];
    if (!world) return;
    fetch("/api/world/" + encodeURIComponent(world) + "/info", { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (info) {
        var roles = (info && info.roles) || [];
        var target = null;
        for (var i = 0; i < roles.length; i += 1) { if (roles[i].name === name) { target = roles[i]; break; } }
        if (target === null) return;
        if (target.role_id === currentRoleId()) return;
        fetch("/api/auth/select-role", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ role_id: target.role_id })
        }).then(function () {
          location.assign("/world/" + encodeURIComponent(world) + "?role_id=" + encodeURIComponent(target.role_id));
        });
      })
      .catch(function () {});
  }, true);
})();
</script>"""

def main() -> int:
    if len(sys.argv) < 2:
        print("用法：install-site-patches.py <站点目录>")
        return 2
    path = sys.argv[1].rstrip("/") + "/index.html"
    text = io.open(path, encoding="utf-8").read()
    if "R571" in text:
        print("已经打过垫片，跳过")
        return 0
    text = text.replace("</body>", SHIM + "</body>", 1)
    io.open(path, "w", encoding="utf-8").write(text)
    print("已写入垫片：" + path)
    return 0

if __name__ == "__main__":
    raise SystemExit(main())