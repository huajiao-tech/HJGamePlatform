import Foundation

@objc public enum HJContentState: Int {
    case checking, downloading, verifying, installing, launching, ready, retryableError, terminalError
}
