// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'create_org_unit_request.dart';

// **************************************************************************
// BuiltValueGenerator
// **************************************************************************

class _$CreateOrgUnitRequest extends CreateOrgUnitRequest {
  @override
  final String kindKey;
  @override
  final String name;
  @override
  final String appUnitId;
  @override
  final String? orgUnitId;
  @override
  final String? parentOrgUnitId;

  factory _$CreateOrgUnitRequest(
          [void Function(CreateOrgUnitRequestBuilder)? updates]) =>
      (CreateOrgUnitRequestBuilder()..update(updates))._build();

  _$CreateOrgUnitRequest._(
      {required this.kindKey,
      required this.name,
      required this.appUnitId,
      this.orgUnitId,
      this.parentOrgUnitId})
      : super._();
  @override
  CreateOrgUnitRequest rebuild(
          void Function(CreateOrgUnitRequestBuilder) updates) =>
      (toBuilder()..update(updates)).build();

  @override
  CreateOrgUnitRequestBuilder toBuilder() =>
      CreateOrgUnitRequestBuilder()..replace(this);

  @override
  bool operator ==(Object other) {
    if (identical(other, this)) return true;
    return other is CreateOrgUnitRequest &&
        kindKey == other.kindKey &&
        name == other.name &&
        appUnitId == other.appUnitId &&
        orgUnitId == other.orgUnitId &&
        parentOrgUnitId == other.parentOrgUnitId;
  }

  @override
  int get hashCode {
    var _$hash = 0;
    _$hash = $jc(_$hash, kindKey.hashCode);
    _$hash = $jc(_$hash, name.hashCode);
    _$hash = $jc(_$hash, appUnitId.hashCode);
    _$hash = $jc(_$hash, orgUnitId.hashCode);
    _$hash = $jc(_$hash, parentOrgUnitId.hashCode);
    _$hash = $jf(_$hash);
    return _$hash;
  }

  @override
  String toString() {
    return (newBuiltValueToStringHelper(r'CreateOrgUnitRequest')
          ..add('kindKey', kindKey)
          ..add('name', name)
          ..add('appUnitId', appUnitId)
          ..add('orgUnitId', orgUnitId)
          ..add('parentOrgUnitId', parentOrgUnitId))
        .toString();
  }
}

class CreateOrgUnitRequestBuilder
    implements Builder<CreateOrgUnitRequest, CreateOrgUnitRequestBuilder> {
  _$CreateOrgUnitRequest? _$v;

  String? _kindKey;
  String? get kindKey => _$this._kindKey;
  set kindKey(String? kindKey) => _$this._kindKey = kindKey;

  String? _name;
  String? get name => _$this._name;
  set name(String? name) => _$this._name = name;

  String? _appUnitId;
  String? get appUnitId => _$this._appUnitId;
  set appUnitId(String? appUnitId) => _$this._appUnitId = appUnitId;

  String? _orgUnitId;
  String? get orgUnitId => _$this._orgUnitId;
  set orgUnitId(String? orgUnitId) => _$this._orgUnitId = orgUnitId;

  String? _parentOrgUnitId;
  String? get parentOrgUnitId => _$this._parentOrgUnitId;
  set parentOrgUnitId(String? parentOrgUnitId) =>
      _$this._parentOrgUnitId = parentOrgUnitId;

  CreateOrgUnitRequestBuilder() {
    CreateOrgUnitRequest._defaults(this);
  }

  CreateOrgUnitRequestBuilder get _$this {
    final $v = _$v;
    if ($v != null) {
      _kindKey = $v.kindKey;
      _name = $v.name;
      _appUnitId = $v.appUnitId;
      _orgUnitId = $v.orgUnitId;
      _parentOrgUnitId = $v.parentOrgUnitId;
      _$v = null;
    }
    return this;
  }

  @override
  void replace(CreateOrgUnitRequest other) {
    _$v = other as _$CreateOrgUnitRequest;
  }

  @override
  void update(void Function(CreateOrgUnitRequestBuilder)? updates) {
    if (updates != null) updates(this);
  }

  @override
  CreateOrgUnitRequest build() => _build();

  _$CreateOrgUnitRequest _build() {
    final _$result = _$v ??
        _$CreateOrgUnitRequest._(
          kindKey: BuiltValueNullFieldError.checkNotNull(
              kindKey, r'CreateOrgUnitRequest', 'kindKey'),
          name: BuiltValueNullFieldError.checkNotNull(
              name, r'CreateOrgUnitRequest', 'name'),
          appUnitId: BuiltValueNullFieldError.checkNotNull(
              appUnitId, r'CreateOrgUnitRequest', 'appUnitId'),
          orgUnitId: orgUnitId,
          parentOrgUnitId: parentOrgUnitId,
        );
    replace(_$result);
    return _$result;
  }
}

// ignore_for_file: deprecated_member_use_from_same_package,type=lint
