cask "project-xiaochun" do
  arch arm: "aarch64", intel: "x64"

  version "0.2.18"
  sha256 arm:   "2bf51441440f0891de67d768d6bef4f50dbafe594717459626d156b36dee3c86",
         intel: "cdfedf1e3eec268d7753eba32fee7b27ea46c1fe087484a7db0a6893b9102b4e"

  url "https://github.com/FireTable/project-xiaochun/releases/download/v#{version}/Project.XiaoChun_#{version}_#{arch}.dmg"
  name "Project XiaoChun"
  desc "100% Client-Native Anime Companion & Transparent Desktop Pet"
  homepage "https://github.com/FireTable/project-xiaochun"

  depends_on :macos

  app "Project XiaoChun.app"

  postflight_steps do
    run "/usr/bin/xattr", args: ["-cr", "/Applications/Project XiaoChun.app"]
  end

  zap trash: [
    "~/Library/Application Support/tech.firetable.xiaochun",
    "~/Library/Preferences/tech.firetable.xiaochun.plist",
    "~/Library/Saved Application State/tech.firetable.xiaochun.savedState",
  ]
end
