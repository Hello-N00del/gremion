// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'correct_membership_request.dart';

// **************************************************************************
// BuiltValueGenerator
// **************************************************************************

class _$CorrectMembershipRequest extends CorrectMembershipRequest {
  @override
  final bool? voting;
  @override
  final Date? validFrom;
  @override
  final Date? validUntil;
  @override
  final String? wahlperiodeId;
  @override
  final Basis? basis;
  @override
  final int? expectedVersion;

  factory _$CorrectMembershipRequest(
          [void Function(CorrectMembershipRequestBuilder)? updates]) =>
      (CorrectMembershipRequestBuilder()..update(updates))._build();

  _$CorrectMembershipRequest._(
      {this.voting,
      this.validFrom,
      this.validUntil,
      this.wahlperiodeId,
      this.basis,
      this.expectedVersion})
      : super._();
  @override
  CorrectMembershipRequest rebuild(
          void Function(CorrectMembershipRequestBuilder) updates) =>
      (toBuilder()..update(updates)).build();

  @override
  CorrectMembershipRequestBuilder toBuilder() =>
      CorrectMembershipRequestBuilder()..replace(this);

  @override
  bool operator ==(Object other) {
    if (identical(other, this)) return true;
    return other is CorrectMembershipRequest &&
        voting == other.voting &&
        validFrom == other.validFrom &&
        validUntil == other.validUntil &&
        wahlperiodeId == other.wahlperiodeId &&
        basis == other.basis &&
        expectedVersion == other.expectedVersion;
  }

  @override
  int get hashCode {
    var _$hash = 0;
    _$hash = $jc(_$hash, voting.hashCode);
    _$hash = $jc(_$hash, validFrom.hashCode);
    _$hash = $jc(_$hash, validUntil.hashCode);
    _$hash = $jc(_$hash, wahlperiodeId.hashCode);
    _$hash = $jc(_$hash, basis.hashCode);
    _$hash = $jc(_$hash, expectedVersion.hashCode);
    _$hash = $jf(_$hash);
    return _$hash;
  }

  @override
  String toString() {
    return (newBuiltValueToStringHelper(r'CorrectMembershipRequest')
          ..add('voting', voting)
          ..add('validFrom', validFrom)
          ..add('validUntil', validUntil)
          ..add('wahlperiodeId', wahlperiodeId)
          ..add('basis', basis)
          ..add('expectedVersion', expectedVersion))
        .toString();
  }
}

class CorrectMembershipRequestBuilder
    implements
        Builder<CorrectMembershipRequest, CorrectMembershipRequestBuilder> {
  _$CorrectMembershipRequest? _$v;

  bool? _voting;
  bool? get voting => _$this._voting;
  set voting(bool? voting) => _$this._voting = voting;

  Date? _validFrom;
  Date? get validFrom => _$this._validFrom;
  set validFrom(Date? validFrom) => _$this._validFrom = validFrom;

  Date? _validUntil;
  Date? get validUntil => _$this._validUntil;
  set validUntil(Date? validUntil) => _$this._validUntil = validUntil;

  String? _wahlperiodeId;
  String? get wahlperiodeId => _$this._wahlperiodeId;
  set wahlperiodeId(String? wahlperiodeId) =>
      _$this._wahlperiodeId = wahlperiodeId;

  BasisBuilder? _basis;
  BasisBuilder get basis => _$this._basis ??= BasisBuilder();
  set basis(BasisBuilder? basis) => _$this._basis = basis;

  int? _expectedVersion;
  int? get expectedVersion => _$this._expectedVersion;
  set expectedVersion(int? expectedVersion) =>
      _$this._expectedVersion = expectedVersion;

  CorrectMembershipRequestBuilder() {
    CorrectMembershipRequest._defaults(this);
  }

  CorrectMembershipRequestBuilder get _$this {
    final $v = _$v;
    if ($v != null) {
      _voting = $v.voting;
      _validFrom = $v.validFrom;
      _validUntil = $v.validUntil;
      _wahlperiodeId = $v.wahlperiodeId;
      _basis = $v.basis?.toBuilder();
      _expectedVersion = $v.expectedVersion;
      _$v = null;
    }
    return this;
  }

  @override
  void replace(CorrectMembershipRequest other) {
    _$v = other as _$CorrectMembershipRequest;
  }

  @override
  void update(void Function(CorrectMembershipRequestBuilder)? updates) {
    if (updates != null) updates(this);
  }

  @override
  CorrectMembershipRequest build() => _build();

  _$CorrectMembershipRequest _build() {
    _$CorrectMembershipRequest _$result;
    try {
      _$result = _$v ??
          _$CorrectMembershipRequest._(
            voting: voting,
            validFrom: validFrom,
            validUntil: validUntil,
            wahlperiodeId: wahlperiodeId,
            basis: _basis?.build(),
            expectedVersion: expectedVersion,
          );
    } catch (_) {
      late String _$failedField;
      try {
        _$failedField = 'basis';
        _basis?.build();
      } catch (e) {
        throw BuiltValueNestedFieldError(
            r'CorrectMembershipRequest', _$failedField, e.toString());
      }
      rethrow;
    }
    replace(_$result);
    return _$result;
  }
}

// ignore_for_file: deprecated_member_use_from_same_package,type=lint
