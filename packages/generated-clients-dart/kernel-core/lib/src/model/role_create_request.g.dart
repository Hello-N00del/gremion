// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'role_create_request.dart';

// **************************************************************************
// BuiltValueGenerator
// **************************************************************************

class _$RoleCreateRequest extends RoleCreateRequest {
  @override
  final String? unitId;
  @override
  final String labelDe;
  @override
  final String labelEn;
  @override
  final BuiltList<String> capabilityKeys;

  factory _$RoleCreateRequest(
          [void Function(RoleCreateRequestBuilder)? updates]) =>
      (RoleCreateRequestBuilder()..update(updates))._build();

  _$RoleCreateRequest._(
      {this.unitId,
      required this.labelDe,
      required this.labelEn,
      required this.capabilityKeys})
      : super._();
  @override
  RoleCreateRequest rebuild(void Function(RoleCreateRequestBuilder) updates) =>
      (toBuilder()..update(updates)).build();

  @override
  RoleCreateRequestBuilder toBuilder() =>
      RoleCreateRequestBuilder()..replace(this);

  @override
  bool operator ==(Object other) {
    if (identical(other, this)) return true;
    return other is RoleCreateRequest &&
        unitId == other.unitId &&
        labelDe == other.labelDe &&
        labelEn == other.labelEn &&
        capabilityKeys == other.capabilityKeys;
  }

  @override
  int get hashCode {
    var _$hash = 0;
    _$hash = $jc(_$hash, unitId.hashCode);
    _$hash = $jc(_$hash, labelDe.hashCode);
    _$hash = $jc(_$hash, labelEn.hashCode);
    _$hash = $jc(_$hash, capabilityKeys.hashCode);
    _$hash = $jf(_$hash);
    return _$hash;
  }

  @override
  String toString() {
    return (newBuiltValueToStringHelper(r'RoleCreateRequest')
          ..add('unitId', unitId)
          ..add('labelDe', labelDe)
          ..add('labelEn', labelEn)
          ..add('capabilityKeys', capabilityKeys))
        .toString();
  }
}

class RoleCreateRequestBuilder
    implements Builder<RoleCreateRequest, RoleCreateRequestBuilder> {
  _$RoleCreateRequest? _$v;

  String? _unitId;
  String? get unitId => _$this._unitId;
  set unitId(String? unitId) => _$this._unitId = unitId;

  String? _labelDe;
  String? get labelDe => _$this._labelDe;
  set labelDe(String? labelDe) => _$this._labelDe = labelDe;

  String? _labelEn;
  String? get labelEn => _$this._labelEn;
  set labelEn(String? labelEn) => _$this._labelEn = labelEn;

  ListBuilder<String>? _capabilityKeys;
  ListBuilder<String> get capabilityKeys =>
      _$this._capabilityKeys ??= ListBuilder<String>();
  set capabilityKeys(ListBuilder<String>? capabilityKeys) =>
      _$this._capabilityKeys = capabilityKeys;

  RoleCreateRequestBuilder() {
    RoleCreateRequest._defaults(this);
  }

  RoleCreateRequestBuilder get _$this {
    final $v = _$v;
    if ($v != null) {
      _unitId = $v.unitId;
      _labelDe = $v.labelDe;
      _labelEn = $v.labelEn;
      _capabilityKeys = $v.capabilityKeys.toBuilder();
      _$v = null;
    }
    return this;
  }

  @override
  void replace(RoleCreateRequest other) {
    _$v = other as _$RoleCreateRequest;
  }

  @override
  void update(void Function(RoleCreateRequestBuilder)? updates) {
    if (updates != null) updates(this);
  }

  @override
  RoleCreateRequest build() => _build();

  _$RoleCreateRequest _build() {
    _$RoleCreateRequest _$result;
    try {
      _$result = _$v ??
          _$RoleCreateRequest._(
            unitId: unitId,
            labelDe: BuiltValueNullFieldError.checkNotNull(
                labelDe, r'RoleCreateRequest', 'labelDe'),
            labelEn: BuiltValueNullFieldError.checkNotNull(
                labelEn, r'RoleCreateRequest', 'labelEn'),
            capabilityKeys: capabilityKeys.build(),
          );
    } catch (_) {
      late String _$failedField;
      try {
        _$failedField = 'capabilityKeys';
        capabilityKeys.build();
      } catch (e) {
        throw BuiltValueNestedFieldError(
            r'RoleCreateRequest', _$failedField, e.toString());
      }
      rethrow;
    }
    replace(_$result);
    return _$result;
  }
}

// ignore_for_file: deprecated_member_use_from_same_package,type=lint
