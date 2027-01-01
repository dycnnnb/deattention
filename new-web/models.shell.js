// Shared navigation for standalone pages. The homepage has its own section tracking.
const header = document.querySelector('body > header');
const category = header.querySelector('.tree');
if (category) document.querySelector('#demo small').after(category);
header.className = 'masthead';
header.innerHTML = `
    <div class="shell topbar">
      <a class="brand" href="/#top"><img src="/mark.svg" alt="" width="25" height="25">DeAttention</a>
      <nav class="main-nav" aria-label="主要导航">
        <a href="/#demo">眼动互动</a><a href="/#motivation">项目初衷</a><a href="/#shares">同学分享</a><a href="/#research">会话研究</a><a href="/models.html">模型介绍</a><a href="/studio/">眼动实验室</a><a href="/simulator/">短视频模拟</a>
      </nav>
      <a class="nav-archive" href="/#archive"><span>资料库</span><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M7 17 17 7M7 7h10v10"/></svg></a>
    </div>
  `;
const active = [...header.querySelectorAll('.main-nav a')].find(a => !a.hash && a.pathname === location.pathname);
active?.setAttribute('aria-current', 'page');
document.body.insertAdjacentHTML('beforeend', `<footer class="site-footer">
    <div class="shell">
      <div class="footer-grid">
        <div><a class="brand" href="/#top"><img src="/mark.svg" alt="" width="25" height="25">DeAttention</a><p>短视频会话节奏研究</p></div>
        <div><h2>探索项目</h2><a href="/#demo">眼动互动</a><a href="/#motivation">项目初衷</a><a href="/#shares">同学分享</a><a href="/#research">会话研究</a><a href="/models.html">模型介绍</a><a href="/studio/">眼动实验室</a><a href="/simulator/">短视频模拟</a></div>
        <div><h2>研究资源</h2><a href="/#archive">资料库</a><a href="https://cnnic.cn/NMediaFile/2026/0304/MAIN1772588317069TUXN3827X8.pdf#page=40">行业报告</a><button class="footer-link" type="button" data-privacy>隐私说明</button></div>
      </div>
    <div class="footer-bottom"><small>Copyright 2026 DeAttention · 科研项目</small><a class="text-link" href="#top">返回顶部<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 19V5m-7 7 7-7 7 7"/></svg></a></div>
    </div>
  </footer>
<dialog class="privacy-card" aria-labelledby="privacy-title" id="privacy">
    <form method="dialog"><button class="dialog-close" type="submit" aria-label="关闭">×</button></form>
    <div class="privacy-emblem"><svg aria-hidden="true" viewBox="0 0 65 46"><path fill="#eab789" stroke="#31231b" d="M49.157 15.69L44.58.655l-12.422 1.96L21.044.654l-8.499 2.615-6.538 5.23-4.576 9.153v11.114l4.576 8.5 7.846 5.23 10.46 1.96 7.845-2.614 9.153 2.615 11.768-2.615 7.846-7.846 1.96-7.191-1.308-5.884-1.96-5.23-10.46-3.922z"/><path fill="#634647" stroke="none" d="M17 13l5-3 4 3-2 5-5 1zm17 6 4-2 4 4-3 5-5-2zM13 28l5-1 5 5-4 5-6-3zm25 6 4-3 5 1-1 5-5 2zm14-13 4-1 4 4-2 4-5-2z"/></svg></div>
    <h2 id="privacy-title">隐私说明</h2><p>首页样本不访问摄像头，也不使用追踪 Cookie。实验室的摄像头画面留在本机。若单独同意上传以运行模型，服务器会保存素材原件和预测结果，最长 7 天，也可提前删除。</p>
    <a href="/#research" data-close-privacy>了解研究边界</a>
  </dialog>`);
document.body.id ||= 'top';
const privacy = document.getElementById('privacy');
document.querySelector('.site-footer [data-privacy]').onclick = () => privacy.showModal();
privacy.querySelector('[data-close-privacy]').onclick = () => privacy.close();
if (document.body.classList.contains('feed-page')) {
  new ResizeObserver(() => {
    document.body.style.setProperty('--feed-header', header.offsetHeight + 'px');
  }).observe(header);
}
