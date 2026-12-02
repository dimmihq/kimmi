require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name         = "KimmiReactNative"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.homepage     = package["homepage"]
  s.license      = package["license"]
  s.authors      = "dimmi"
  s.platforms    = { :ios => "13.4" }
  s.source       = { :git => "https://github.com/dimmihq/kimmi.git", :tag => "v#{s.version}" }
  s.source_files = "ios/**/*.{h,m,mm,swift}"
  s.swift_version = "5.0"
  s.frameworks   = "UIKit"
  s.dependency "React-Core"
end
