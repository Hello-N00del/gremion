// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'seat_written.dart';

// **************************************************************************
// BuiltValueGenerator
// **************************************************************************

class _$SeatWritten extends SeatWritten {
  @override
  final String id;
  @override
  final int rowVersion;
  @override
  final String? conferredRoleKey;

  factory _$SeatWritten([void Function(SeatWrittenBuilder)? updates]) =>
      (SeatWrittenBuilder()..update(updates))._build();

  _$SeatWritten._(
      {required this.id, required this.rowVersion, this.conferredRoleKey})
      : super._();
  @override
  SeatWritten rebuild(void Function(SeatWrittenBuilder) updates) =>
      (toBuilder()..update(updates)).build();

  @override
  SeatWrittenBuilder toBuilder() => SeatWrittenBuilder()..replace(this);

  @override
  bool operator ==(Object other) {
    if (identical(other, this)) return true;
    return other is SeatWritten &&
        id == other.id &&
        rowVersion == other.rowVersion &&
        conferredRoleKey == other.conferredRoleKey;
  }

  @override
  int get hashCode {
    var _$hash = 0;
    _$hash = $jc(_$hash, id.hashCode);
    _$hash = $jc(_$hash, rowVersion.hashCode);
    _$hash = $jc(_$hash, conferredRoleKey.hashCode);
    _$hash = $jf(_$hash);
    return _$hash;
  }

  @override
  String toString() {
    return (newBuiltValueToStringHelper(r'SeatWritten')
          ..add('id', id)
          ..add('rowVersion', rowVersion)
          ..add('conferredRoleKey', conferredRoleKey))
        .toString();
  }
}

class SeatWrittenBuilder implements Builder<SeatWritten, SeatWrittenBuilder> {
  _$SeatWritten? _$v;

  String? _id;
  String? get id => _$this._id;
  set id(String? id) => _$this._id = id;

  int? _rowVersion;
  int? get rowVersion => _$this._rowVersion;
  set rowVersion(int? rowVersion) => _$this._rowVersion = rowVersion;

  String? _conferredRoleKey;
  String? get conferredRoleKey => _$this._conferredRoleKey;
  set conferredRoleKey(String? conferredRoleKey) =>
      _$this._conferredRoleKey = conferredRoleKey;

  SeatWrittenBuilder() {
    SeatWritten._defaults(this);
  }

  SeatWrittenBuilder get _$this {
    final $v = _$v;
    if ($v != null) {
      _id = $v.id;
      _rowVersion = $v.rowVersion;
      _conferredRoleKey = $v.conferredRoleKey;
      _$v = null;
    }
    return this;
  }

  @override
  void replace(SeatWritten other) {
    _$v = other as _$SeatWritten;
  }

  @override
  void update(void Function(SeatWrittenBuilder)? updates) {
    if (updates != null) updates(this);
  }

  @override
  SeatWritten build() => _build();

  _$SeatWritten _build() {
    final _$result = _$v ??
        _$SeatWritten._(
          id: BuiltValueNullFieldError.checkNotNull(id, r'SeatWritten', 'id'),
          rowVersion: BuiltValueNullFieldError.checkNotNull(
              rowVersion, r'SeatWritten', 'rowVersion'),
          conferredRoleKey: conferredRoleKey,
        );
    replace(_$result);
    return _$result;
  }
}

// ignore_for_file: deprecated_member_use_from_same_package,type=lint
