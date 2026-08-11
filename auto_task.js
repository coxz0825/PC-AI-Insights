// auto_task.js
// 运行环境：Node.js 18+

// ⚠️ 请将这里的 URL 替换为您真实的 Firebase Realtime Database 根地址
const DB_URL = "https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app";
const APP_ID = "1_676319801033_web_fe725fd11529ebef886718"; // 已经清洗过特殊字符的系统ID

// 1. 获取北京时间今天的日期 (YYYY-MM-DD)
const getBJDate = () => {
    const d = new Date(new Date().toLocaleString("en-US", {timeZone: "Asia/Shanghai"}));
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const todayStr = getBJDate();

async function runTask() {
    console.log(`[${todayStr}] 开始执行自动研报任务...`);

    try {
        // 2. 从 Firebase REST API 读取最新配置
        console.log("正在拉取云端配置...");
        const configRes = await fetch(`${DB_URL}/artifacts/${APP_ID}/settings/config.json`);
        const settings = await configRes.json();
        
        if (!settings || !settings.modules) {
            throw new Error("未能获取到云端配置，或配置为空。");
        }

        // 3. 检查今日是否已生成，防止重复生成
        const reportRes = await fetch(`${DB_URL}/artifacts/${APP_ID}/reports/${todayStr}.json`);
        const existingReport = await reportRes.json();
        if (existingReport && existingReport.date === todayStr) {
            console.log("今日研报已存在，跳过执行。");
            return;
        }

        // 4. 组装大模型 Prompt
        const mPrompt = settings.modules.map(m => `[标识: ${m.name}] 要求:"${m.description}"`).join('\n');
        const wPrompt = (settings.coreWebsites || []).map(w => `[标识: ${w.name}] 要求:"${w.description}"`).join('\n');

        const prompt = `你是顶尖商业分析师。今天:${todayStr}。
请极尽详细地深度洞察以下板块:
【业务模块】\n${mPrompt}
【核心生态】\n${wPrompt}

【最严格的生成指令 - 违者重罚】
1. 每一个板块的 content 字段绝对不能少于 400 字！包含具体数字和厂商名称。
2. 返回合法 JSON，不准留空任何 content。
3. moduleId 和 siteId 必须原封不动地填写上面给的 [标识] 名称。
4. 必须伪造或引用真实的 references (sources) 链接。

输出纯JSON对象：
{"summary":"(撰写一段气势磅礴的宏观全局摘要，不少于300字)","moduleData":[{"moduleId":"填入标识","deconstructedIntents":["词1"],"content":"(详实分析)","sentiment":"positive","sources":[{"title":"标题","url":"#"}]}],"websiteData":[{"siteId":"填入标识","content":"(详实剖析)","sources":[{"title":"...","url":"#"}]}]}`;

        // 5. 调用大模型 (优先使用 GitHub Secrets 保护的密钥，没有则用配置里的)
        const apiKey = process.env.DEEPSEEK_API_KEY || settings.deepseekApiKey;
        const endpoint = (settings.deepseekBaseUrl || "https://api.deepseek.com").replace(/\/+$/, '') + '/chat/completions';
        
        console.log("正在请求大模型引擎...");
        const aiRes = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
            body: JSON.stringify({ 
                model: settings.deepseekModel || "deepseek-chat", 
                messages: [{role:'user', content: prompt}] 
            })
        });

        if (!aiRes.ok) throw new Error(`大模型请求失败: HTTP ${aiRes.status}`);
        const aiData = await aiRes.json();
        let text = aiData.choices[0].message.content;

        // 6. 清洗数据并解析 JSON
        let cleanText = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
        cleanText = cleanText.replace(/```json/gi,'').replace(/```/g,'').trim();
        const firstBrace = cleanText.indexOf('{');
        const lastBrace = cleanText.lastIndexOf('}');
        if (firstBrace !== -1 && lastBrace !== -1) cleanText = cleanText.substring(firstBrace, lastBrace + 1);
        
        const reportData = JSON.parse(cleanText);
        
        const finalPayload = {
            date: todayStr,
            timestamp: Date.now(),
            summary: reportData.summary || "生成成功，但未提供摘要。",
            moduleData: reportData.moduleData || [],
            websiteData: reportData.websiteData || []
        };

        // 7. 通过 REST API 将结果推送到 Firebase
        console.log("数据处理完成，正在回传云端数据库...");
        const saveRes = await fetch(`${DB_URL}/artifacts/${APP_ID}/reports/${todayStr}.json`, {
            method: 'PUT', // PUT 会直接覆盖该节点
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(finalPayload)
        });

        if (!saveRes.ok) throw new Error("数据库保存失败！");
        
        console.log("✅ 自动化研报任务圆满完成！");

    } catch (error) {
        console.error("❌ 任务执行中断:", error.message);
        process.exit(1); // 抛出异常使 Actions 标红报错，方便您排查
    }
}

runTask();