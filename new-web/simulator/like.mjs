/* From Uiverse.io by Praashoo7 - https://uiverse.io/Praashoo7/moody-sloth-42
MIT License, Copyright (c) Praashoo7 (Prashant) */
const social = document.querySelector('.feed-social');
if (social) {
  social.innerHTML = `
    <label class="feed-social-icon feed-like">
      <input type="checkbox" id="feed-like" aria-label="点赞">
      <span class="like-disc" aria-hidden="true">
        <svg viewBox="0 0 50 50" width="38" height="38">
          <path d="M24.10 6.29Q28.34 7.56 28 12Q27.56 15.1 27.13 18.19A.45 .45 4.5 0 0 27.57 18.7Q33.16 18.79 38.75 18.75Q42.13 18.97 43.23 21.45Q43.91 22.98 43.27 26.05Q40.33 40.08 40.19 40.44Q38.85 43.75 35.5 43.75H7.29A1.03 1.02 0 0 1 6.26 42.73L6.42 19.43A.54 .51 -89.4 0 1 6.93 18.9L14.74 18.79A2.52 2.31 11.6 0 0 16.91 17.49L22.04 7.17A1.74 1.73 21.6 0 1 24.1 6.29Z M21.92 14.42Q20.76 16.58 19.74 18.79Q18.74 20.93 18.72 23.43Q18.65 31.75 18.92 40.06A.52 .52 88.9 0 0 19.44 40.56L35.51 40.5A1.87 1.83 5.9 0 0 37.33 39.05L40.51 23.94Q40.92 22.03 38.96 21.97L23.95 21.57A.49 .47 2.8 0 1 23.47 21.06Q23.76 17.64 25 12Q25.58 9.36 24.28 10.12Q23.8 10.4 23.5 11.09Q22.79 12.8 21.92 14.42Z M15.57 22.41A.62 .62 0 0 0 14.95 21.79H10.01A.62 .62 0 0 0 9.39 22.41V40.07A.62 .62 0 0 0 10.01 40.69H14.95A.62 .62 0 0 0 15.57 40.07Z" fill-rule="evenodd"/>
          <circle r="1.51" cy="37.5" cx="12.49"/>
        </svg>
      </span>
      <span class="like-tip" aria-hidden="true">已点赞</span>
    </label>`;
  const likeStyle = new CSSStyleSheet();
  likeStyle.replaceSync(`
    .feed-player .feed-social .feed-like {
      position:relative;overflow:visible;width:48px;height:48px;background:none;
      border:0;border-radius:10px;box-shadow:none;backdrop-filter:none;filter:drop-shadow(0 1px 3px #0009)
    }
    .feed-like .like-disc {
      position:absolute;inset:0;display:grid;place-items:center;border-radius:10px;
      background:#10141552;transition:background .2s ease-in-out
    }
    .feed-player .feed-like .like-disc svg {
      width:38px;height:38px;stroke:none;fill:#ffffffba;transform-origin:bottom left;transition:transform .4s ease-in-out,fill .4s ease-in-out
    }
    .feed-like .like-tip {
      position:absolute;inset:0;opacity:0;pointer-events:none;text-align:center;
      color:white;font:700 14px/20px system-ui;white-space:nowrap;text-shadow:0 1px 4px black
    }
    @media(hover:hover){
      .feed-like:hover .like-disc{background:#10141588}
      .feed-player .feed-like:hover .like-disc svg{fill:white;transform:rotate(-8deg)}
    }
    .feed-player .feed-like:has(input:focus-visible){outline:2px solid #ffffff94;outline-offset:2px}
    .feed-like input:checked + .like-disc{background:#203e36a6}
    .feed-player .feed-like input:checked + .like-disc svg{fill:#afe4c8;transform:none;transform-origin:center}
    @media(prefers-reduced-motion:no-preference){
      .feed-like input:checked ~ .like-tip{animation:feed-liked .6s}
      .feed-like input:checked + .like-disc svg{animation:feed-jump .5s}
      @keyframes feed-liked{30%,85%{opacity:1}100%{transform:translateY(-2em)}}
      @keyframes feed-jump{50%{transform:translateY(-.5em) rotate(-8deg)}100%{transform:translateY(0)}}
    }
  `);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets,likeStyle];
}
