import type { NextConfig } from "next";

const apiBase = process.env.NEXT_PUBLIC_SERVER_URL || 'http://localhost:8080/api';
const apiUrl = new URL(apiBase);
const apiPrefix = apiUrl.pathname.replace(/\/$/, '');
const withPWA = require('next-pwa')({
  dest: 'public',
  register: true,
  skipWaiting: true,
  disable: process.env.NODE_ENV === 'development', // 개발 환경에서 PWA 완전 비활성화
  publicExcludes: [
    '!robots.txt',
    '!sitemap.xml'
  ],
  buildExcludes: [
    /app-build-manifest\.json$/,        // 빌드 매니페스트 제외
    /react-loadable-manifest\.json$/,   // React 로더블 매니페스트 제외
    /_next\/.*$/,                       // _next 폴더 전체 제외
    /\.map$/,                           // 소스맵 파일 제외
    /manifest$/,                        // 기타 매니페스트 파일 제외
    /asset-manifest\.json$/,            // 에셋 매니페스트 제외
    /service-worker\.js$/               // 서비스 워커 JS 파일 제외 (중복 방지)
  ],
  runtimeCaching: [
    {
      urlPattern: new RegExp('^' + (apiUrl.origin + apiPrefix).replace(/[.*+?^\${}()|[\]\\]/g, '\\$&') +
        '/(?:auth/me|sse/(?:notifications|subscribe))(?:\\?|$)|^' +
        (apiUrl.origin + apiPrefix).replace(/[.*+?^\${}()|[\]\\]/g, '\\$&') +
        '/diary/\\d+\\?(?=[^#]*__pikuFresh=)'),
      handler: 'NetworkOnly',
    },
    {
      urlPattern: ({ request, url }: { request: Request; url: URL }) =>
        request.method === 'GET' &&
        request.headers.get('Cache-Control')?.includes('no-store') === true &&
        (/\/auth\/me$/.test(url.pathname) || /\/diary\/user\/[^/]+\/monthly$/.test(url.pathname)),
      handler: 'NetworkOnly',
    },
    {
      urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
      handler: 'CacheFirst',
      options: {
        cacheName: 'google-fonts',
        expiration: {
          maxEntries: 4,
          maxAgeSeconds: 365 * 24 * 60 * 60 // 1 year
        }
      }
    },
    {
      urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
      handler: 'CacheFirst',
      options: {
        cacheName: 'google-fonts-stylesheets',
        expiration: {
          maxEntries: 4,
          maxAgeSeconds: 365 * 24 * 60 * 60 // 1 year
        }
      }
    },
    {
      urlPattern: /\.(?:jpg|jpeg|gif|png|svg|ico|webp)$/i,
      handler: 'StaleWhileRevalidate',
      options: {
        cacheName: 'static-image-assets',
        expiration: {
          maxEntries: 64,
          maxAgeSeconds: 24 * 60 * 60 // 24 hours
        }
      }
    },
    {
      urlPattern: /\.(?:js|css)$/i,
      handler: 'StaleWhileRevalidate',
      options: {
        cacheName: 'static-js-css-assets',
        expiration: {
          maxEntries: 32,
          maxAgeSeconds: 24 * 60 * 60 // 24 hours
        }
      }
    },
    {
      urlPattern: /^https?.*/,
      handler: 'NetworkFirst',
      options: {
        cacheName: 'offlineCache',
        expiration: {
          maxEntries: 200,
          maxAgeSeconds: 24 * 60 * 60 // 24 hours
        },
        cacheableResponse: {
          statuses: [0, 200]
        }
      }
    }
  ]
});

const nextConfig: NextConfig = {
  webpack(config, { webpack }) {
    config.plugins.push(new webpack.DefinePlugin({ __PIKU_API_BASE__: JSON.stringify(apiBase) }));
    return config;
  },
  images: {
    unoptimized: true,
    remotePatterns: [
      {
        protocol: 'http',
        hostname: 'localhost',
        port: '8080',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'storage.pikume.com',
        pathname: '/**',
      },
    ],
  },
  // PWA 호환성을 위한 추가 헤더
  async headers() {
    return [
      {
        source: '/site.webmanifest',
        headers: [
          {
            key: 'Content-Type',
            value: 'application/manifest+json',
          },
        ],
      },
      {
        source: '/sitemap.xml',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, s-maxage=3600, stale-while-revalidate=86400',
          },
          {
            key: 'Content-Type',
            value: 'application/xml; charset=utf-8',
          },
        ],
      },
      {
        source: '/robots.txt',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, s-maxage=3600, stale-while-revalidate=86400',
          },
          {
            key: 'Content-Type',
            value: 'text/plain; charset=utf-8',
          },
        ],
      },
      {
        source: '/sw.js',
        headers: [
          {
            key: 'Cache-Control',
            value: 'no-cache, no-store, must-revalidate',
          },
          {
            key: 'Content-Type',
            value: 'application/javascript',
          },
        ],
      },
    ];
  },
};

export default withPWA(nextConfig);
