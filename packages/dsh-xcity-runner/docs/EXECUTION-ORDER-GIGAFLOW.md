# GIGAFLOW 代码到手后的执行顺序（团队合并版）

> 来源：五个人各自的 `notes/team-plan.md` 合并。排序不是投票结果，是他们给出的**失败模式论证**。
> 我只做合并与去重，判断是他们的。

## 第 0 步：先证明「有代码」（所有人一致排第一）

```bash
find repo -type f | wc -l          # 期望 > 0；0 就是没代码
git -C repo rev-parse --is-inside-work-tree   # 期望 true
```

**为什么排第一**：空目录下 `grep` 返回退出码 1、零行，和「代码里没有这个东西」长得一模一样。
不做这一步，后面每条结论都可能是把「没有代码」误读成「没有这个实现」。
（陈栋实测：`find repo -type f | wc -l` = 0，`git rev-parse` 报 not a git repository。）

## 第 1 步：找奖励的落点（三条并行，不互相替代）

```bash
git ls-files | grep -iE "reward|rwd|scor|cost" | head -30        # 先看文件名
ls -d */ 2>/dev/null | head -40                                   # 看有没有 reward/ planning/ 模块目录
grep -rniE "(def|class)\s+\w*(reward|cost|score)\w*" --include=*.py --include=*.cc --include=*.h . | head -40
```

**判定**：拿到「文件:行号」就记下来，后面都围绕它；一条都没有，说明命名不是这套，**别换词硬猜**，转第 2 步。

## 第 2 步：锚点证伪（决定整份计划是否成立）

```bash
grep -rniE "planned_traj|plan_traj|rollout_traj|traj_reward" . --include=*.py --include=*.cc --include=*.h --include=*.hpp
```

| 结果 | 含义 | 下一步 |
| --- | --- | --- |
| 命中，且在同一文件里有 goal/crash 等字样 | 文档的核心指控成立：现有实现算的是轨迹奖励 | 进第 3 步 |
| 不命中 | 锚点错了（或不在这个仓库） | **停下来问人**，不要继续盲搜 |

## 第 3 步：看签名，判断范式（最便宜的一次裁决）

```bash
python3 -c "import ast,sys,pathlib;\nfor p in pathlib.Path('.').rglob('*.py'):\n    try: t=ast.parse(p.read_text(errors='ignore'))\n    except Exception: continue\n    for n in ast.walk(t):\n        if isinstance(n,(ast.FunctionDef,ast.ClassDef)) and ('reward' in n.name.lower() or 'cost' in n.name.lower()):\n            print(p, n.name, getattr(n,'lineno'))"
```

（陈栋的方案：AST 比 grep 准，能直接看参数个数；等价替代是 `grep -n "def .*reward" <file>` 后人工看签名。）

**判定**：入参是 `planned_trajectory` → 四条分歧（范式不匹配 / 缺状态-动作映射 / 过度依赖轨迹 / 实时性）同时成立，
这是结构问题、不是打补丁能解决的，**先回报再动代码**。

## 第 4 步：数参数（唯一会输出数字的一步）

文档说「12 个参数 = 9 权重 + 3 辅助」，但那 3 个辅助参数**从头到尾没点名**（刘忍在 peer-review 里指出）。
把权重区间（goal 1–3、crash 5–15、offroad 2–8、redlight 3–10、comfort 0.1–1、l-align 0.5–2、speed 0.1–0.5、
progress 0.5–2、yield 1–5）逐个对上；对不上的就是那 3 个辅助参数，或者文档的 12 是错的。

## 环境事实（陈栋实测，别再踩）

| 项 | 值 |
| --- | --- |
| python3 | **3.8.10**（训练代码多半要 3.10+） |
| pytest | **没装**（`No module named pytest`） |
| 替代 | `python3 -m unittest discover` |

## 停止条件（谁都可以用）

第 2 步不命中、且第 1 步也没有 reward/cost/score 之类命名 → **假设整体失效，停下来问人**。
继续换关键词搜只会制造「我查过了」的假象。