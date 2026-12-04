#import <Foundation/Foundation.h>

static BOOL GPDescriptorMatch(id value, NSString *pattern) {
    if (![value isKindOfClass:NSString.class]) return NO;
    NSRange range = [value rangeOfString:pattern options:NSRegularExpressionSearch];
    return range.location == 0 && range.length == [value length];
}
/// Authenticated server selection. No local game, engine or capability inventory.
static BOOL GPValidLaunchDescriptor(id value, NSString *sdkVersion) {
    if (![value isKindOfClass:NSDictionary.class]) return NO;
    NSDictionary *game = value;
    NSString *mgID = game[@"mg_id"];
    if (!GPDescriptorMatch(mgID, @"[1-9][0-9]{0,18}") || mgID.longLongValue <= 0 ||
        ![mgID isEqual:[NSString stringWithFormat:@"%lld", mgID.longLongValue]]) return NO;
    if (!GPDescriptorMatch(game[@"module"], @"[A-Za-z0-9][A-Za-z0-9._-]{0,63}") ||
        !GPDescriptorMatch(game[@"module_version"], @"[A-Za-z0-9][A-Za-z0-9._-]{0,63}") ||
        !GPDescriptorMatch(game[@"content_game_id"], @"[A-Za-z0-9][A-Za-z0-9._-]{0,127}") ||
        ![game[@"sdk_version"] isEqual:sdkVersion] || ![game[@"name"] isKindOfClass:NSString.class]) return NO;
    return YES;
}
static BOOL GPValidResource(id value) {
    if (![value isKindOfClass:NSDictionary.class]) return NO;
    NSDictionary *resource=value;
    if (![resource[@"url"] isKindOfClass:NSString.class] || !GPDescriptorMatch(resource[@"sha256"], @"[0-9a-f]{64}") ||
        ![resource[@"platform"] isEqual:@"ios"] || ![resource[@"size"] isKindOfClass:NSNumber.class] ||
        CFGetTypeID((__bridge CFTypeRef)resource[@"size"])==CFBooleanGetTypeID() ||
        strchr("cislqCISLQ", [resource[@"size"] objCType][0])==NULL ||
        [resource[@"size"] longLongValue]<=0 || [resource[@"size"] longLongValue]>64*1024*1024) return NO;
    NSURLComponents *source=[NSURLComponents componentsWithString:resource[@"url"]];
    return [source.scheme isEqual:@"https"] && source.host.length && !source.user && !source.password && !source.fragment;
}
static BOOL GPSameLaunchDescriptor(NSDictionary *left, NSDictionary *right) {
    for (NSString *key in @[@"mg_id", @"module", @"module_version", @"content_game_id", @"sdk_version"])
        if (![left[key] isEqual:right[key]]) return NO;
    return YES;
}
