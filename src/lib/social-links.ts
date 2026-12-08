export interface SocialLinksConfig {
  github: {
    label: string;
    url: string;
  };
  wechat: {
    label: string;
    id: string | null;
    qrImage: string | null;
    placeholderText: string;
  };
  steam: {
    label: string;
    url: string | null;
    placeholderText: string;
  };
}

/**
 * Centralized social profile links for Header icons.
 * Keep unconfigured handles as `null` — never fabricate placeholder IDs or URLs.
 */
export const SOCIAL_LINKS: SocialLinksConfig = {
  github: {
    label: 'GitHub 个人主页',
    url: 'https://github.com/KRAFTWERKFANS',
  },
  wechat: {
    label: '微信联系方式',
    id: 'lyz19195488753',
    qrImage: null,
    placeholderText: '微信号待配置',
  },
  steam: {
    label: 'Steam 个人主页',
    url: 'https://steamcommunity.com/profiles/76561198147329769/',
    placeholderText: 'Steam 主页待配置',
  },
};
