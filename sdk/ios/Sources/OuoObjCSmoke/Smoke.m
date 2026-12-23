// Compile-only: every public Objective-C call of OuoSDK (mobile SDK spec section 5, ADR-0015
// decision 3). Built for iOS by CI (the package scheme); never linked into an app.
@import Foundation;
@import OuoSDK;
#import "OuoObjCSmoke.h"

void OuoObjCSmokeRun(void) {
    OuoConfig *config = [[OuoConfig alloc] initWithEndpoint:[NSURL URLWithString:@"https://otel.example.com"] projectId:@"demo" projectToken:@"pt" serviceName:@"objc"];
    config.environment = @"smoke";
    config.userId = @"u1";
    config.session.sampleRate = 0.5;
    config.session.backgroundTimeout = 600;
    config.tracing.propagateTo = @[@"https://api.example.com"];
    config.tracing.sessionBaggage = YES;
    config.replay.enabled = YES;
    config.replay.mode = @"pixel/frames";
    config.replay.excludeScreens = @[@"Payment*"];
    config.consent.required = YES;
    config.privacy.urlQueryAllow = @[@"page"];
    config.errors.hangs = YES;
    config.timeline.tapLabels = NO;
    config.vitals.enabled = YES;
    config.transport.shutdownDeadline = 1;
    config.resourceAttributes = @{@"team": @"store"};
    config.sanitizeUrl = ^NSString *(NSString *url) { return url; };
    config.beforeSend = ^OuoRecord *(OuoRecord *record) {
        if ([record.name isEqualToString:@"noise"]) return nil;
        record.attributes = @{@"seen": @YES};
        return record;
    };
    (void)config.problem;
    (void)[[OuoConfig alloc] initWithEndpointString:@"https://otel.example.com" projectId:@"demo" projectToken:@"pt" serviceName:@"objc"];
    [Ouo start:config];
    (void)Ouo.isRunning;
    [Ouo setConsentWithTelemetry:YES replay:YES];
    [Ouo setUser:@"u1"];
    [Ouo setUser:@"u1" attributes:@{@"plan": @"pro"}];
    [Ouo setAttributes:@{@"store": @12}];
    [Ouo removeAttribute:@"store"];
    [Ouo setGlobalAttributes:@{@"app.flavor": @"beta"}];
    [Ouo clearUser];
    [Ouo restartSession];
    [Ouo recordActivity];
    [Ouo trackNavigation:@"Home" attributes:nil];
    [Ouo trackScreen:@"Home"];
    [Ouo trackTap:@"buy"];
    [Ouo recordEvent:@"checkout" attributes:@{@"items": @3, @"express": @YES} body:nil];
    [Ouo addEvent:@"checkout" attributes:nil];
    [Ouo log:OuoLogLevelInfo message:@"line" attributes:nil];
    NSError *error = [NSError errorWithDomain:@"d" code:1 userInfo:nil];
    NSException *exception = [NSException exceptionWithName:@"E" reason:@"r" userInfo:nil];
    [Ouo recordError:error attributes:nil];
    [Ouo recordException:exception attributes:nil];
    [Ouo captureError:error attributes:nil];
    [Ouo captureException:exception attributes:nil];
    OuoSpan *span = [Ouo startSpan:@"work" attributes:nil];
    [span setAttribute:@"k" value:@1];
    [span setError:@"failed"];
    (void)[Ouo startSpan:@"remote" attributes:nil traceparent:span.traceparent];
    [span end];
    [Ouo withSpan:@"block" attributes:nil block:^(OuoSpan *s) { [s setAttribute:@"inside" value:@YES]; }];
    NSString *feedbackId = [Ouo feedback:@"slow" contact:nil screenshot:NO];
    (void)feedbackId;
    [Ouo reportFullyDisplayed];
    [Ouo.replay pause];
    [Ouo.replay resume];
    [Ouo.replay capture];
    [Ouo.replay hideScreen];
    [Ouo.replay showScreen];
    (void)Ouo.replay.isRecording;
    [Ouo flushWithCompletion:^{}];
    [Ouo shutdownWithCompletion:^{}];
    (void)Ouo.sessionId;
    (void)Ouo.userId;
    (void)Ouo.sessionAttributes;
}
