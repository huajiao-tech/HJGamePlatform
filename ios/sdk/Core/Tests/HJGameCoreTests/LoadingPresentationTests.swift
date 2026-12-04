import XCTest
@testable import HJGameCore

final class LoadingPresentationTests: XCTestCase {
    func testOnlyDownloadShowsARealClampedFraction() {
        let known = LoadingPresentation(state: .downloading, completed: 37, total: 100, code: nil, hasRetry: false)
        XCTAssertEqual(known.fraction, 0.37)
        XCTAssertEqual(known.caption, "下载中 37%")
        XCTAssertNil(LoadingPresentation(state: .downloading, completed: 8, total: 0, code: nil, hasRetry: false).fraction)
        for state in [HJContentState.checking, .verifying, .installing, .launching, .ready] {
            XCTAssertNil(LoadingPresentation(state: state, completed: 100, total: 100, code: nil, hasRetry: false).fraction)
        }
        XCTAssertEqual(LoadingPresentation(state: .downloading, completed: Int64.max, total: 1, code: nil, hasRetry: false).fraction, 1)
        XCTAssertEqual(LoadingPresentation(state: .downloading, completed: -1, total: 1, code: nil, hasRetry: false).fraction, 0)
    }
    func testTerminalErrorsDoNotOfferRetryOrExposeRawErrorText() {
        for code in ["GAME_DISABLED", "CATALOG_SIGNATURE", "CAPABILITY_MISSING", "INCOMPATIBLE_ENGINE"] {
            let value = LoadingPresentation(state: .terminalError, completed: 0, total: 0, code: code, hasRetry: true)
            XCTAssertTrue(value.failed); XCTAssertFalse(value.canRetry)
            XCTAssertFalse(value.message.contains(code))
        }
        XCTAssertTrue(LoadingPresentation(state: .retryableError, completed: 0, total: 0, code: "NETWORK", hasRetry: true).canRetry)
        XCTAssertFalse(LoadingPresentation(state: .retryableError, completed: 0, total: 0, code: "NETWORK", hasRetry: false).canRetry)
        XCTAssertTrue(LoadingPresentation(state: .retryableError, completed: 0, total: 0, code: "STORAGE", hasRetry: true).message.contains("存储"))
    }
}
