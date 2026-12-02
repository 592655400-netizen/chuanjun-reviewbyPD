const http = require('http');

const text = [
  '## 一句话结论\n',
  '天辉赢在**前 15 分钟的资源交换**：两路优势被滚成塔差，夜魇的核心始终没有安全的打钱空间。\n\n',
  '## 阵容与分路\n',
  '- 天辉：小小、马格纳斯、冰女、火猫、巫医，强先手、强推塔。\n',
  '- 夜魇：幽鬼、帕克、潮汐、拉比克、双头龙，偏后期团战。\n\n',
  '## 对线与前中期\n',
  '天辉中路马格纳斯 6 级后连续两波游走，直接打穿了夜魇的下路一塔。\n\n',
  '## 关键转折\n',
  '1. 12:40 天辉拿下夜魇下路一塔，视野压进野区。\n',
  '2. 21:10 肉山团，夜魇阵型被跳大撕开，经济差被拉开到 8k。\n\n',
  '## 经济与出装\n',
  '幽鬼 GPM 落后 120，BKB 晚出 4 分钟，导致第二波团战无法进场。\n\n',
  '## 双方改进建议\n',
  '- 天辉：优势期把视野做成“可撤退的进攻”，不要为一个人头交掉两座塔。\n',
  '- 夜魇：落后时优先换边路资源，避免没视野接第一波团。\n\n',
  '## 本场 MVP\n',
  '马格纳斯（Tiny 玩家）：参战率 78%，两波关键跳大直接决定比赛。\n',
].join('');

http
  .createServer(async (req, res) => {
    if (req.method === 'POST' && req.url.includes('/chat/completions')) {
      let body = '';
      for await (const c of req) body += c;
      let parsed = {};
      try { parsed = JSON.parse(body); } catch { /* ignore */ }
      const msgs = parsed.messages || [];
      console.log('[mock] model=', parsed.model, 'messages=', msgs.length);
      const userMsg = msgs.filter((m) => m.role === 'user').pop();
      if (userMsg) console.log('[mock] user head:', userMsg.content.slice(0, 600).replace(/\n/g, ' | '));
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      const chunks = text.match(/[\s\S]{1,18}/g) || [];
      for (const c of chunks) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`);
        await new Promise((r) => setTimeout(r, 8));
      }
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    res.writeHead(404).end('not found');
  })
  .listen(3020, () => console.log('mock openai on 3020'));
