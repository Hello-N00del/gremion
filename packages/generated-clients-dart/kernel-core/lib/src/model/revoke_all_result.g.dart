// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'revoke_all_result.dart';

// **************************************************************************
// BuiltValueGenerator
// **************************************************************************

class _$RevokeAllResult extends RevokeAllResult {
  @override
  final BuiltList<Grant> grants;
  @override
  final BuiltList<DerivedGrant> remainingDerived;

  factory _$RevokeAllResult([void Function(RevokeAllResultBuilder)? updates]) =>
      (RevokeAllResultBuilder()..update(updates))._build();

  _$RevokeAllResult._({required this.grants, required this.remainingDerived})
      : super._();
  @override
  RevokeAllResult rebuild(void Function(RevokeAllResultBuilder) updates) =>
      (toBuilder()..update(updates)).build();

  @override
  RevokeAllResultBuilder toBuilder() => RevokeAllResultBuilder()..replace(this);

  @override
  bool operator ==(Object other) {
    if (identical(other, this)) return true;
    return other is RevokeAllResult &&
        grants == other.grants &&
        remainingDerived == other.remainingDerived;
  }

  @override
  int get hashCode {
    var _$hash = 0;
    _$hash = $jc(_$hash, grants.hashCode);
    _$hash = $jc(_$hash, remainingDerived.hashCode);
    _$hash = $jf(_$hash);
    return _$hash;
  }

  @override
  String toString() {
    return (newBuiltValueToStringHelper(r'RevokeAllResult')
          ..add('grants', grants)
          ..add('remainingDerived', remainingDerived))
        .toString();
  }
}

class RevokeAllResultBuilder
    implements Builder<RevokeAllResult, RevokeAllResultBuilder> {
  _$RevokeAllResult? _$v;

  ListBuilder<Grant>? _grants;
  ListBuilder<Grant> get grants => _$this._grants ??= ListBuilder<Grant>();
  set grants(ListBuilder<Grant>? grants) => _$this._grants = grants;

  ListBuilder<DerivedGrant>? _remainingDerived;
  ListBuilder<DerivedGrant> get remainingDerived =>
      _$this._remainingDerived ??= ListBuilder<DerivedGrant>();
  set remainingDerived(ListBuilder<DerivedGrant>? remainingDerived) =>
      _$this._remainingDerived = remainingDerived;

  RevokeAllResultBuilder() {
    RevokeAllResult._defaults(this);
  }

  RevokeAllResultBuilder get _$this {
    final $v = _$v;
    if ($v != null) {
      _grants = $v.grants.toBuilder();
      _remainingDerived = $v.remainingDerived.toBuilder();
      _$v = null;
    }
    return this;
  }

  @override
  void replace(RevokeAllResult other) {
    _$v = other as _$RevokeAllResult;
  }

  @override
  void update(void Function(RevokeAllResultBuilder)? updates) {
    if (updates != null) updates(this);
  }

  @override
  RevokeAllResult build() => _build();

  _$RevokeAllResult _build() {
    _$RevokeAllResult _$result;
    try {
      _$result = _$v ??
          _$RevokeAllResult._(
            grants: grants.build(),
            remainingDerived: remainingDerived.build(),
          );
    } catch (_) {
      late String _$failedField;
      try {
        _$failedField = 'grants';
        grants.build();
        _$failedField = 'remainingDerived';
        remainingDerived.build();
      } catch (e) {
        throw BuiltValueNestedFieldError(
            r'RevokeAllResult', _$failedField, e.toString());
      }
      rethrow;
    }
    replace(_$result);
    return _$result;
  }
}

// ignore_for_file: deprecated_member_use_from_same_package,type=lint
