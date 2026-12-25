require 'yaml'

pubspec = YAML.load_file(File.join(__dir__, '..', 'pubspec.yaml'))
unless File.directory?(File.join(__dir__, 'ouo11y_flutter/Sources/ouo11y_flutter/Vendor'))
  raise 'ouo11y_flutter: the native sources are missing, run `dart tool/sync_native.dart` in sdk/flutter'
end

Pod::Spec.new do |s|
  s.name             = 'ouo11y_flutter'
  s.version          = pubspec['version']
  s.summary          = 'ouo real user monitoring for Flutter: native crashes, hangs and the replay queue'
  s.description      = pubspec['description']
  s.homepage         = pubspec['homepage']
  s.license          = { :type => 'Apache-2.0', :file => '../LICENSE' }
  s.author           = 'ouo11y'
  s.source           = { :path => '.' }
  s.platform         = :ios, '15.0'
  s.swift_version    = '5.9'
  s.static_framework = true
  s.dependency 'Flutter'
  s.library          = 'z'

  # One pod: Flutter does not resolve other local pods of a plugin. The C headers are in its umbrella,
  # which is how the Swift files see them here (a module of their own in Swift Package Manager).
  s.source_files        = 'ouo11y_flutter/Sources/**/*.{swift,c,h}'
  s.public_header_files = 'ouo11y_flutter/Sources/ouo11y_flutter_native/include/*.h'
  s.resource_bundles    = { 'ouo11y_flutter_privacy' => ['ouo11y_flutter/Sources/ouo11y_flutter/PrivacyInfo.xcprivacy'] }
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES', 'EXCLUDED_ARCHS[sdk=iphonesimulator*]' => 'i386' }
end
