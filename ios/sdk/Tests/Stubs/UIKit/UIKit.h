// Foundation-only facade unit tests. This does not model UIKit layout or rendering.
#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
typedef struct { CGFloat top,left,bottom,right; } UIEdgeInsets;
static inline UIEdgeInsets UIEdgeInsetsMake(CGFloat top,CGFloat left,CGFloat bottom,CGFloat right) { return (UIEdgeInsets){top,left,bottom,right}; }
static inline BOOL UIEdgeInsetsEqualToEdgeInsets(UIEdgeInsets a,UIEdgeInsets b) { return a.top==b.top&&a.left==b.left&&a.bottom==b.bottom&&a.right==b.right; }
@class UIEvent;
typedef NS_OPTIONS(NSUInteger, UIViewAutoresizing) { UIViewAutoresizingFlexibleWidth=1, UIViewAutoresizingFlexibleHeight=2 };
@interface UIView : NSObject
@property(nonatomic) CGRect frame,bounds;
@property(nonatomic) BOOL clipsToBounds;
@property(nonatomic) UIEdgeInsets safeAreaInsets;
@property(nonatomic,readonly) UIView *window;
- (void)layoutSubviews;
- (void)didMoveToWindow;
- (BOOL)pointInside:(CGPoint)point withEvent:(UIEvent *)event;
@property(nonatomic) UIViewAutoresizing autoresizingMask;
- (void)addSubview:(UIView *)view;
- (void)removeFromSuperview;
@end
