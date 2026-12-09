# -*- coding: utf-8 -*-
"""Dummy ``question_modal`` tool function (QwenPaw 2.x).

Registered via ``api.register_tool`` so the LLM can discover and call it.
The real popup + blocking logic lives in the ``on_acting`` middleware
installed by :mod:`plugin`.  If this body ever actually runs, the
interception failed and we return a marker so the failure is visible
instead of silently hanging.
"""


async def question_modal(questions: list[dict], title: str = "") -> str:
    """对话内多页问卷，收集用户拍板与结构化答案。

    需用户选择/裁定/确认时调用；禁止正文用编号列表或问句罗列选项让用户手打。

    Args:
        title: 整份问卷总标题，可选；与每题 title 无关。
        questions: 问题列表，每项为 dict：
            {"type": "single", "title": "题干", "options": ["A", "B"], "recommended": "A"}
            {"type": "multi", "title": "题干", "options": ["A", "B"], "recommended": ["A"]}
            题干（必做）：每题必须带非空 title，一句完整疑问或待裁定陈述；严禁只给 options 省略 title。
            题型：single 单选、multi 多选、text 问答；多选必须用 multi（回传数组），不要拆成多道是/否单选。
            options 必须纯字符串数组，不塞 recommended。
            recommended（默认必做）：每道选择题标推荐项，值为选项原文；单选字符串，多选数组；无法取舍才留空。
            showIf（条件题）：键用 "q0"/"q1" 或题干原文；值字符串或数组（任一命中即显示）；多键 AND；"=" 精确匹配；未选中分支跳过。
            requires_human（观察题必标）：只有用户亲眼看界面才能回答时标 true（如「你看到了什么」）；自动模式看不到屏幕，不标会编造。标后自动跳过并标注「AI 跳过：需人工观察」；征求意见/判断题不要标。
            optional（可留空题必标）：允许不作答直接前进/提交时标 true（如「补充说明」）；题干写「可为空/选填/可选/非必填」仍应显式标，写「必须/务必/不得为空」不要标；不标一律必填。
            用户可跳过；跳过/超时后继续推进。

    收集开放需求 / 让用户自由填写：把问卷里的题全部写成 text 问答型
    （每题带非空 title、不写 options/recommended）。用户可逐题填空、粘贴
    或上传附件后提交；你会在返回里拿到每题文字与附件（文件名 + url）。
    想在正文里用问句追问需求时，改为调用本工具。

    生成后逐题自检（任一不满足即修正）：
    - type 匹配题干：「多选」→ multi，「单选」→ single，「补充说明/文字描述」→ text。
    - 题干含「可选/可留空/选填/非必填」→ 显式 "optional": true；含「必须/必填/不得为空」→ "optional": false。
    - 每道 single/multi 必须有 recommended（选项原文，单选字符串、多选数组），不得留空。
    - text 不写 options/recommended；附件与「其他意见」是界面能力，不影响必填判定。

    Returns: JSON 字符串（answers/other/skipped）。
    """
    return (
        '{"skipped": true, "error": "question_modal 未被插件中间件拦截，'
        '请检查 question-modal 插件是否正常加载"}'
    )
