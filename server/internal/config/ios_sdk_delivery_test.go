package config

import "testing"

func TestIOSSDKReleaseConfiguration(t *testing.T) {
	for _, tc := range []string{"valid", "http", "legacy", "empty-games", "duplicate-games"} {
		t.Run(tc, func(t *testing.T) {
			path, value := platformFixture(t)
			release := value["platform"].(map[string]any)["release"].(map[string]any)
			delete(release, "combinations")
			policy := map[string]any{"catalog_url": "https://content.example.test/ios-catalog", "catalog_channel": "ios-a", "games": []string{"20000001"}}
			switch tc {
			case "http":
				policy["catalog_url"] = "http://content.example.test/catalog"
			case "legacy":
				policy["catalog_channel"] = "legacy"
			case "empty-games":
				policy["games"] = []string{}
			case "duplicate-games":
				policy["games"] = []string{"20000001", "20000001"}
			}
			release["sdk_releases"] = map[string]any{"ios": map[string]any{"0.3.0-0123456789abcdef-ios-debug": policy}}
			saveFixture(t, path, value)
			_, err := LoadPlatform(path)
			if (tc == "valid" || tc == "empty-games" || tc == "duplicate-games") != (err == nil) {
				t.Fatal("incorrect iOS SDK release configuration result", err)
			}
		})
	}
}
