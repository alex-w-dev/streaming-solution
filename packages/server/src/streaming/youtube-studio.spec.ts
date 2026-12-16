import {
  youtubeStudioChromePath,
  youtubeStudioNeedsLogin,
} from './youtube-studio';

describe('YouTube Studio helpers', () => {
  it('detects the Google login redirect used by Studio', () => {
    expect(
      youtubeStudioNeedsLogin(
        'https://accounts.google.com/v3/signin/identifier?continue=https://studio.youtube.com/',
      ),
    ).toBe(true);
    expect(
      youtubeStudioNeedsLogin(
        'https://studio.youtube.com/video/ZSplQe32j4A/livestreaming',
      ),
    ).toBe(false);
  });

  it('finds a local Chrome or Edge when one is installed', () => {
    const path = youtubeStudioChromePath();
    if (process.platform === 'win32') expect(path).toBeTruthy();
  });
});
