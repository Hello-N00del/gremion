// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'tenures_ended_tenures_inner.dart';

// **************************************************************************
// BuiltValueGenerator
// **************************************************************************

class _$TenuresEndedTenuresInner extends TenuresEndedTenuresInner {
  @override
  final String tenureId;
  @override
  final int rowVersion;
  @override
  final String changeId;

  factory _$TenuresEndedTenuresInner(
          [void Function(TenuresEndedTenuresInnerBuilder)? updates]) =>
      (TenuresEndedTenuresInnerBuilder()..update(updates))._build();

  _$TenuresEndedTenuresInner._(
      {required this.tenureId,
      required this.rowVersion,
      required this.changeId})
      : super._();
  @override
  TenuresEndedTenuresInner rebuild(
          void Function(TenuresEndedTenuresInnerBuilder) updates) =>
      (toBuilder()..update(updates)).build();

  @override
  TenuresEndedTenuresInnerBuilder toBuilder() =>
      TenuresEndedTenuresInnerBuilder()..replace(this);

  @override
  bool operator ==(Object other) {
    if (identical(other, this)) return true;
    return other is TenuresEndedTenuresInner &&
        tenureId == other.tenureId &&
        rowVersion == other.rowVersion &&
        changeId == other.changeId;
  }

  @override
  int get hashCode {
    var _$hash = 0;
    _$hash = $jc(_$hash, tenureId.hashCode);
    _$hash = $jc(_$hash, rowVersion.hashCode);
    _$hash = $jc(_$hash, changeId.hashCode);
    _$hash = $jf(_$hash);
    return _$hash;
  }

  @override
  String toString() {
    return (newBuiltValueToStringHelper(r'TenuresEndedTenuresInner')
          ..add('tenureId', tenureId)
          ..add('rowVersion', rowVersion)
          ..add('changeId', changeId))
        .toString();
  }
}

class TenuresEndedTenuresInnerBuilder
    implements
        Builder<TenuresEndedTenuresInner, TenuresEndedTenuresInnerBuilder> {
  _$TenuresEndedTenuresInner? _$v;

  String? _tenureId;
  String? get tenureId => _$this._tenureId;
  set tenureId(String? tenureId) => _$this._tenureId = tenureId;

  int? _rowVersion;
  int? get rowVersion => _$this._rowVersion;
  set rowVersion(int? rowVersion) => _$this._rowVersion = rowVersion;

  String? _changeId;
  String? get changeId => _$this._changeId;
  set changeId(String? changeId) => _$this._changeId = changeId;

  TenuresEndedTenuresInnerBuilder() {
    TenuresEndedTenuresInner._defaults(this);
  }

  TenuresEndedTenuresInnerBuilder get _$this {
    final $v = _$v;
    if ($v != null) {
      _tenureId = $v.tenureId;
      _rowVersion = $v.rowVersion;
      _changeId = $v.changeId;
      _$v = null;
    }
    return this;
  }

  @override
  void replace(TenuresEndedTenuresInner other) {
    _$v = other as _$TenuresEndedTenuresInner;
  }

  @override
  void update(void Function(TenuresEndedTenuresInnerBuilder)? updates) {
    if (updates != null) updates(this);
  }

  @override
  TenuresEndedTenuresInner build() => _build();

  _$TenuresEndedTenuresInner _build() {
    final _$result = _$v ??
        _$TenuresEndedTenuresInner._(
          tenureId: BuiltValueNullFieldError.checkNotNull(
              tenureId, r'TenuresEndedTenuresInner', 'tenureId'),
          rowVersion: BuiltValueNullFieldError.checkNotNull(
              rowVersion, r'TenuresEndedTenuresInner', 'rowVersion'),
          changeId: BuiltValueNullFieldError.checkNotNull(
              changeId, r'TenuresEndedTenuresInner', 'changeId'),
        );
    replace(_$result);
    return _$result;
  }
}

// ignore_for_file: deprecated_member_use_from_same_package,type=lint
