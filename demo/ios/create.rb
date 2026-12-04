require 'fileutils'
require 'optparse'
require 'uri'
require 'xcodeproj'

options = {}
OptionParser.new do |p|
  p.on('--output PATH') { |v| options[:output] = v }
  p.on('--ui-automation') { options[:ui_automation] = true }
  p.on('--team TEAM') { |v| options[:team] = v }
  p.on('--origin URL') { |v| options[:origin] = v }
  p.on('--sdk-package PATH') { |v| options[:sdk] = v }
end.parse!
abort 'Pass --output <generated build directory>' unless options[:output]
origin = options[:origin] || ENV['DEMO_PUBLIC_ORIGIN']
begin
  url = URI.parse(origin.to_s)
  abort 'Pass --origin <HTTPS origin> or set DEMO_PUBLIC_ORIGIN' unless url.scheme == 'https' && url.host &&
    url.path.empty? && url.userinfo.nil? && url.query.nil? && url.fragment.nil? && (1..65535).cover?(url.port)
rescue URI::InvalidURIError
  abort 'Pass an HTTPS origin without a path'
end
abort 'Pass --sdk-package <verified iOS SDK directory>' unless options[:sdk]
options[:sdk] = File.realpath(options[:sdk])
verifier = File.expand_path('../../scripts/verify-ios-sdk.py', __dir__)
abort 'SDK package verification failed' unless system('python3', verifier, '--package', options[:sdk])
destination = File.expand_path(options[:output])
abort 'Output already exists' if File.exist?(destination)
FileUtils.mkdir_p(destination)
FileUtils.cp_r(File.join(__dir__, 'Sources'), destination)
File.write(File.join(destination, 'Sources', 'DemoBuildConfig.swift'),
           "enum DemoBuildConfig { static let origin = #{origin.dump} }\n")
project = Xcodeproj::Project.new(File.join(destination, 'GamePlatformDemo.xcodeproj'))
target = project.new_target(:application, 'GamePlatformDemo', :ios, '15.0')
sources = project.main_group.new_group('Sources', 'Sources')
Dir.children(File.join(destination, 'Sources')).sort.each do |name|
  reference = sources.new_file(name)
  target.source_build_phase.add_file_reference(reference) if File.extname(name) == '.swift'
end
target.build_configurations.each do |config|
  config.build_settings.merge!({
    'PRODUCT_BUNDLE_IDENTIFIER' => 'dev.gameplatform.demo', 'PRODUCT_NAME' => 'GamePlatformDemo',
    'SWIFT_VERSION' => '5.0', 'CLANG_ENABLE_OBJC_ARC' => 'YES', 'IPHONEOS_DEPLOYMENT_TARGET' => '15.0',
    'GENERATE_INFOPLIST_FILE' => 'YES', 'INFOPLIST_KEY_CFBundleDisplayName' => '游戏平台 Demo',
    'INFOPLIST_KEY_UILaunchScreen_Generation' => 'YES', 'INFOPLIST_KEY_UISupportedInterfaceOrientations' => 'UIInterfaceOrientationPortrait',
    'LD_RUNPATH_SEARCH_PATHS' => ['$(inherited)', '@executable_path/Frameworks'], 'TARGETED_DEVICE_FAMILY' => '1',
    'CODE_SIGN_STYLE' => 'Automatic', 'MARKETING_VERSION' => '1.0.0', 'CURRENT_PROJECT_VERSION' => '1'
  })
  config.build_settings['DEVELOPMENT_TEAM'] = options[:team] if options[:team]
end
if options[:sdk]
  frameworks = project.main_group.new_group('SDK')
  embed = target.new_copy_files_build_phase('Embed SDK Frameworks')
  embed.dst_subfolder_spec = '10'
  %w[HJGameCore HJBilliardsCapability HJGomokuCapability GamePlatformV2].each do |name|
    reference = frameworks.new_file(File.join(options[:sdk], "#{name}.xcframework"))
    target.frameworks_build_phase.add_file_reference(reference)
    embed.add_file_reference(reference).settings = { 'ATTRIBUTES' => ['CodeSignOnCopy', 'RemoveHeadersOnCopy'] }
  end
end
if options[:ui_automation]
  FileUtils.cp_r(File.join(__dir__, 'UITests'), destination)
  tests = project.new_target(:ui_test_bundle, 'GamePlatformDemoUITests', :ios, '15.0')
  tests.add_dependency(target)
  group = project.main_group.new_group('UITests', 'UITests')
  tests.source_build_phase.add_file_reference(group.new_file('DemoDeviceTests.swift'))
  tests.build_configurations.each do |configuration|
    configuration.build_settings.merge!({'PRODUCT_BUNDLE_IDENTIFIER' => 'dev.gameplatform.demo.uitests', 'SWIFT_VERSION' => '5.0', 'GENERATE_INFOPLIST_FILE' => 'YES', 'TEST_TARGET_NAME' => 'GamePlatformDemo', 'CODE_SIGN_STYLE' => 'Automatic', 'TARGETED_DEVICE_FAMILY' => '1'})
    configuration.build_settings['DEVELOPMENT_TEAM'] = options[:team] if options[:team]
  end
end
project.save
scheme = Xcodeproj::XCScheme.new; scheme.add_build_target(target); scheme.add_test_target(tests) if tests; scheme.save_as(File.join(destination, 'GamePlatformDemo.xcodeproj'), 'GamePlatformDemo', true)
puts destination
