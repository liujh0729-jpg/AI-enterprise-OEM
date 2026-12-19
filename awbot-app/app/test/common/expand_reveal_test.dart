// ExpandReveal: opening grows the height from the top and fades the content in;
// closing fades the content out first and only then takes the subtree off the
// tree. Through all of it the width stays the one it was given, and the height
// never passes the content's own size, so nothing overflows the page.

import 'package:dsh_app/ui/common/expand_reveal.dart';
import 'package:dsh_app/ui/theme/theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

const _contentHeight = 120.0;
const _boxWidth = 300.0;

/// A page with an [ExpandReveal] over a fixed-size body, in a column as the
/// app places it.
Widget _host({required bool open, bool reduced = false}) => MaterialApp(
  theme: buildLightTheme(),
  home: Builder(
    builder: (context) => MediaQuery(
      data: MediaQuery.of(context).copyWith(disableAnimations: reduced),
      child: Scaffold(
        body: Column(
          children: [
            SizedBox(
              width: _boxWidth,
              child: ExpandReveal(
                key: const ValueKey('reveal'),
                open: open,
                child: const SizedBox(key: ValueKey('body'), height: _contentHeight, child: Text('内容')),
              ),
            ),
          ],
        ),
      ),
    ),
  ),
);

Finder get _reveal => find.byKey(const ValueKey('reveal'));

/// The space the reveal takes on the page.
Size _shown(WidgetTester tester) => tester.getSize(_reveal);

double _fade(WidgetTester tester) => tester
    .widget<FadeTransition>(find.descendant(of: _reveal, matching: find.byType(FadeTransition)).first)
    .opacity
    .value;

void main() {
  testWidgets('a tap grows it from nothing to its size, fading in behind, and it comes to rest', (tester) async {
    await tester.pumpWidget(_host(open: false));
    expect(find.byKey(const ValueKey('body')), findsNothing);
    expect(_shown(tester).height, 0);

    await tester.pumpWidget(_host(open: true));
    await tester.pump();
    expect(tester.hasRunningAnimations, isTrue, reason: 'the tap starts it');
    // The size is the size transition's, so the rest of the checks read it there.
    final sized = find.descendant(of: _reveal, matching: find.byType(SizeTransition));
    expect(sized, findsOneWidget);

    // Part way: taller than nothing, shorter than the content, width untouched.
    await tester.pump(const Duration(milliseconds: 100));
    final part = _shown(tester);
    expect(part.height, greaterThan(0));
    expect(part.height, lessThan(_contentHeight));
    expect(part.width, _boxWidth);
    expect(_fade(tester), inExclusiveRange(0, 1));
    expect(tester.takeException(), isNull);

    // Every frame up to rest: never wider than given, never taller than the
    // content and never shrinking, so the column below cannot overflow.
    var last = part.height;
    var frames = 0;
    while (tester.hasRunningAnimations) {
      expect(++frames, lessThan(120), reason: 'a 280 ms reveal ends well within 2 s');
      await tester.pump(const Duration(milliseconds: 16));
      final size = _shown(tester);
      expect(size.width, _boxWidth);
      expect(size.height, inInclusiveRange(last, _contentHeight));
      last = size.height;
    }
    expect(_shown(tester).height, _contentHeight, reason: 'lands exactly on the content');
    expect(_fade(tester), 1);
    expect(find.byKey(const ValueKey('body')), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('closing keeps the content while the height shrinks, then takes it off', (tester) async {
    await tester.pumpWidget(_host(open: true));
    await tester.pumpAndSettle();
    expect(_shown(tester).height, _contentHeight);

    await tester.pumpWidget(_host(open: false));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    expect(find.byKey(const ValueKey('body')), findsOneWidget, reason: 'fades out before it disappears');
    final part = _shown(tester);
    expect(part.height, inExclusiveRange(0, _contentHeight));
    expect(part.width, _boxWidth);
    expect(_fade(tester), inExclusiveRange(0, 1));

    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('body')), findsNothing);
    expect(_shown(tester).height, 0);
    expect(tester.hasRunningAnimations, isFalse);
  });

  testWidgets('with animations removed it is open or closed at once', (tester) async {
    await tester.pumpWidget(_host(open: false, reduced: true));
    await tester.pumpWidget(_host(open: true, reduced: true));
    await tester.pumpAndSettle();
    expect(_shown(tester).height, _contentHeight);

    await tester.pumpWidget(_host(open: false, reduced: true));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('body')), findsNothing);
    expect(_shown(tester).height, 0);
  });
}
