// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'tenures_ended.dart';

// **************************************************************************
// BuiltValueGenerator
// **************************************************************************

class _$TenuresEnded extends TenuresEnded {
  @override
  final BuiltList<TenuresEndedTenuresInner> tenures;

  factory _$TenuresEnded([void Function(TenuresEndedBuilder)? updates]) =>
      (TenuresEndedBuilder()..update(updates))._build();

  _$TenuresEnded._({required this.tenures}) : super._();
  @override
  TenuresEnded rebuild(void Function(TenuresEndedBuilder) updates) =>
      (toBuilder()..update(updates)).build();

  @override
  TenuresEndedBuilder toBuilder() => TenuresEndedBuilder()..replace(this);

  @override
  bool operator ==(Object other) {
    if (identical(other, this)) return true;
    return other is TenuresEnded && tenures == other.tenures;
  }

  @override
  int get hashCode {
    var _$hash = 0;
    _$hash = $jc(_$hash, tenures.hashCode);
    _$hash = $jf(_$hash);
    return _$hash;
  }

  @override
  String toString() {
    return (newBuiltValueToStringHelper(r'TenuresEnded')
          ..add('tenures', tenures))
        .toString();
  }
}

class TenuresEndedBuilder
    implements Builder<TenuresEnded, TenuresEndedBuilder> {
  _$TenuresEnded? _$v;

  ListBuilder<TenuresEndedTenuresInner>? _tenures;
  ListBuilder<TenuresEndedTenuresInner> get tenures =>
      _$this._tenures ??= ListBuilder<TenuresEndedTenuresInner>();
  set tenures(ListBuilder<TenuresEndedTenuresInner>? tenures) =>
      _$this._tenures = tenures;

  TenuresEndedBuilder() {
    TenuresEnded._defaults(this);
  }

  TenuresEndedBuilder get _$this {
    final $v = _$v;
    if ($v != null) {
      _tenures = $v.tenures.toBuilder();
      _$v = null;
    }
    return this;
  }

  @override
  void replace(TenuresEnded other) {
    _$v = other as _$TenuresEnded;
  }

  @override
  void update(void Function(TenuresEndedBuilder)? updates) {
    if (updates != null) updates(this);
  }

  @override
  TenuresEnded build() => _build();

  _$TenuresEnded _build() {
    _$TenuresEnded _$result;
    try {
      _$result = _$v ??
          _$TenuresEnded._(
            tenures: tenures.build(),
          );
    } catch (_) {
      late String _$failedField;
      try {
        _$failedField = 'tenures';
        tenures.build();
      } catch (e) {
        throw BuiltValueNestedFieldError(
            r'TenuresEnded', _$failedField, e.toString());
      }
      rethrow;
    }
    replace(_$result);
    return _$result;
  }
}

// ignore_for_file: deprecated_member_use_from_same_package,type=lint
